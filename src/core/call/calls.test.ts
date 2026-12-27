import { must, say, scenario } from "../../../tests/helpers/proofSay";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Card, cardSchema } from "@shared/cards";
import { callChannels } from "@shared/channels/call";
import type { FmEvent } from "@shared/events";
import * as m from "@shared/i18n/messages.generated";
import { KEYBOARD_COMMANDS } from "@shared/keyboardCommands";
import {
  type CallLive,
  GROK_VOICE_MODEL,
  LIVE_VOICE_APPROVAL_VERSION,
  LIVE_VOICE_GROK_PROVIDER,
} from "@shared/liveVoice";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { throughNow } from "../askedFromTheCommand";
import { CardDrafts } from "../orchestrator/cardDrafts";
import {
  cardChangedResult,
  cardPressedResult,
  coversEarlier,
  GO_TO_REFUSALS,
  MOVE_UNANSWERED_RESULT,
  moveRefusedResult,
  NOT_A_MOVE_RESULT,
  SECTION_REFUSALS,
  sectionShownResult,
  WORK_FAILED_RESULT,
} from "../prompts/liveVoiceCall";
import { CardStore } from "../storage/cardStore";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import type { CallCard } from "./callCards";
import { type CallFirstMate, Calls, callCapabilities, LIVE_VOICE_CALL_PURPOSE } from "./calls";
import { callTraces } from "./callTrace";
import type { LiveVoiceKeys } from "./liveVoiceKeys";
import {
  LIVE_VOICE_CHECK_PURPOSE,
  LiveVoiceModels,
  type LiveVoiceModelsOptions,
} from "./liveVoiceModels";
import type { VoiceCardHost } from "./voiceCardActs";
import { VoiceStandIn } from "./voiceStandIn";

/**
 * INF-13678, from the captain's words: a call should "feel like a phone call
 * with the first mate", the first mate "needs to be aware of what card i'm
 * looking at, and able to take immediate actions", and "the voice model IS
 * the first mate". Each test runs the real call service and Grok Voice
 * adapter against a stand-in for xAI's realtime address, so it shows what
 * the app sends and does, never what a real voice model says.
 */

const MERGE_CARD = cardSchema.parse({
  id: "card-merge-footer",
  title: "Merge the footer fix?",
  body: "<p>The footer no longer overlaps the last card on small windows.</p>",
  author: "crewmate",
  meta: "Fix the footer overlap",
  priority: 1,
  status: "ready",
  createdAt: 1000,
  actions: [
    { id: "merge", label: "Merge", default: true },
    { id: "wait", label: "Not now" },
  ],
});

const RELEASE_NOTE = cardSchema.parse({
  id: "card-release-note",
  title: "Release 0.29 is out",
  body: "<p>The phone apps caught up to 0.29.</p>",
  author: "firstmate",
  meta: "Infinitary",
  priority: 1,
  status: "ready",
  createdAt: 2000,
  actions: [],
});

const CARDS = new Map<string, Card>([MERGE_CARD, RELEASE_NOTE].map((card) => [card.id, card]));

/** The cards the home lists for a call, as `homeCallCards` reads them: the merge card on the stack, the note put aside. */
const LISTED: CallCard[] = [
  {
    id: MERGE_CARD.id,
    title: MERGE_CARD.title,
    task: "Fix the footer overlap",
    key: "INF-15233",
    place: { place: "on_stack" },
  },
  { id: RELEASE_NOTE.id, title: RELEASE_NOTE.title, place: { place: "aside" } },
];

/** Gemini is not under test here: no key is kept. */
const NO_GEMINI_KEY: LiveVoiceKeys = {
  has: () => false,
  available: () => true,
  set: async () => {},
  remove: async () => {},
  models: async () => ({ ok: false, why: "no-key" }),
  token: async () => ({ ok: false, why: "no-key" }),
};

/** Nor are the voices of the other accounts (`voiceSources.test.ts`): there are none. */
const NO_OTHER_ACCOUNTS: Pick<LiveVoiceModelsOptions, "bedrock" | "openAi" | "openRouter"> = {
  bedrock: {
    accounts: () => [],
    place: async () => undefined,
    connect: () => () => Promise.reject(new Error("no Bedrock account")),
  },
  openAi: { accounts: () => [], socket: () => Promise.reject(new Error("no OpenAI key")) },
  openRouter: { accounts: () => [], key: async () => undefined },
};

type Converse = Parameters<CallFirstMate["converse"]>[0];

let standIn: VoiceStandIn;
let grokUrl: string;
let settings: SettingsStore;
let models: LiveVoiceModels;
let callsOptions: ConstructorParameters<typeof Calls>[0];
let usage: { taskId: string; accountId?: string; model: { provider: string; id: string } }[];
let listeners: ((event: FmEvent) => void)[];
let asked: Converse[];
let spokenAnswers: string[][];
let calls: Calls;
let heard: CallLive[];
let listed: CallCard[];
let gone: (() => void) | undefined;

const broadcast = (event: FmEvent) => {
  for (const listener of listeners) listener(event);
};

/** Waits for the stand-in or the listener to see something, without a fixed sleep. */
async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  for (let tries = 0; tries < 400; tries += 1) {
    const value = read();
    if (value !== undefined && value !== false) return value;
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`never saw ${what}`);
}

const listener = {
  hear: (live: CallLive) => heard.push(live),
  onGone: (go: () => void) => {
    gone = go;
  },
};

/** The call's voices on the Grok stand-in, with `extra` options such as a speech detector. */
function modelsWith(extra: Partial<ConstructorParameters<typeof LiveVoiceModels>[0]>) {
  return new LiveVoiceModels({
    settings,
    keys: NO_GEMINI_KEY,
    grokAccounts: () => [{ id: "grok-personal", enabled: true, kind: "subscription_oauth" }],
    bindGrok: async () => ({
      isUsingOAuth: () => true,
      getAuth: async () => ({ auth: { apiKey: "grok-sign-in-token" } }),
    }),
    grokUrl,
    ...NO_OTHER_ACCOUNTS,
    geminiUrl: "http://127.0.0.1:9",
    recordUsage: (input) => usage.push(input),
    testCallMs: 2_000,
    ...extra,
  });
}

beforeEach(async () => {
  standIn = new VoiceStandIn();
  grokUrl = await standIn.start();
  settings = new SettingsStore(openInMemoryDatabase());
  usage = [];
  listeners = [];
  asked = [];
  spokenAnswers = [];
  heard = [];
  listed = LISTED;
  gone = undefined;
  models = modelsWith({});
  let asks = 0;
  callsOptions = {
    voices: models,
    firstMate: {
      converse: async (turn) => {
        asked.push(turn);
        turn.onAsk(`ask-${++asks}`);
      },
      spokenOnCall: (askIds) => spokenAnswers.push([...askIds]),
    },
    card: (id) => CARDS.get(id),
    cards: () => listed,
    onEvent: (hear) => {
      listeners.push(hear);
      return () => {
        listeners = listeners.filter((entry) => entry !== hear);
      };
    },
    recordUsage: (input) => usage.push(input),
  };
  calls = new Calls(callsOptions);
});

afterEach(async () => {
  await standIn.stop();
});

const pickGrok = () =>
  settings.setLiveVoice({
    version: 1,
    pick: { source: "xai", model: GROK_VOICE_MODEL },
    approvals: { xai: LIVE_VOICE_APPROVAL_VERSION },
  });

async function startCall(cardId?: string): Promise<string> {
  pickGrok();
  const started = await calls.start(cardId ? { cardId } : {}, listener);
  if (!started.started) throw new Error(`call did not start: ${started.reason}`);
  return started.callId;
}

// ---- the live proof ----
describe("the live proof", () => {
  it("interrupt-during-call", async () => {
    scenario("interrupt-during-call", "the newest of two open requests is interrupted (real call code, stand-in voice)");
    const callId = await startCall();
    const older = standIn.askForWork("Show me the board");
    await until(() => asked[0], "the first request");
    broadcast({ type: "user_turn", text: "Show me the board", spoken: true, askId: "ask-1" });
    const newer = standIn.askForWork("What waits for me?");
    await until(() => asked[1], "the second request");
    broadcast({ type: "user_turn", text: "What waits for me?", spoken: true, askId: "ask-2" });
    const outputOf = (id: string) =>
      (standIn.received.find((r) => r.type === "conversation.item.create" && (r.item as { call_id?: string }).call_id === id)?.item as { output?: string })?.output;
    broadcast({ type: "firstmate_reply", text: "Interrupted", interrupted: true, askId: "ask-2" });
    await until(() => outputOf(newer), "a result for the interrupted request");
    say(`      the voice is told: ${outputOf(newer)}`);
    must("the interrupted request's result", outputOf(newer), WORK_FAILED_RESULT);
    say(`      the older request's result: ${outputOf(older) ?? "(still open)"}`);
    must("any result says Interrupted", [outputOf(newer), outputOf(older)].some((o) => o?.includes("Interrupted")), false);
    must("requests recorded as answered aloud", spokenAnswers, []);
    must("the call is still on", calls.live, true);
    calls.end(callId);
  }, 30_000);
});
