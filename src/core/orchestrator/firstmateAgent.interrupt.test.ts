import { must, say, scenario } from "../../../tests/helpers/proofSay";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { parseServedInput } from "@shared/servedFrame";
import { describe, expect, it, vi } from "vitest";
import {
  type FakeSession,
  fakeClockEachTest,
  fakeSession,
  notifyProse,
  resumeOf,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { BoundsWatcher } from "../session/bounds";
import type { ModelSession } from "../session/session";
import { COMMAND_WAIT_MS } from "../session/stillRunning";
import {
  FIRSTMATE_RECIPIENT,
  INBOX_GRACE_MS,
  InboxStore,
  WAKE_COALESCE_MS,
} from "../storage/inboxStore";
import { FIRSTMATE_FAILURE_CARD_ID } from "./hostCards";
import { TURN_ROWS } from "./routineWakes";
import { OPENING_LIMIT_MS } from "./seatOpening";

fakeClockEachTest();

/*
 * The captain's ask of 2026-12-27: "after being interrupted, we should inject
 * something into the next turn telling first mate the user manually
 * interrupted the last turn and likely due to it being stuck on a tool or
 * something - it should avoid getting stuck again", and their answers to its
 * plan: only a press ends a turn that ignores its limit, and the message the
 * turn was on waits, marked Interrupted, with Try again.
 */

const STOP_WAIT_MS = 5_000;
const MESSAGE = "look into the gauge";
const REPORT = "[fm-op] the rigging report is in";
const BY_HAND = "The captain interrupted your last turn by hand";

type Setup = NonNullable<Parameters<typeof setup>[0]>;

/** The app over sessions that ignore their stop unless `answers` says otherwise. */
function app(
  options: {
    answers?: boolean;
    /** Openings that never land, counted from the first. */
    hungOpenings?: number;
    setup?: Setup;
  } = {},
) {
  const sessions: FakeSession[] = [];
  const letGo: FakeSession[] = [];
  const aborts: FakeSession[] = [];
  const closes = new Map<FakeSession, () => void>();
  const ticks = new Set<(now: number) => void>();
  const watcher = new BoundsWatcher({
    now: () => Date.now(),
    register: (_name, _period, run) => {
      ticks.add(run);
      return () => ticks.delete(run);
    },
  });
  // The next conversation opens on this one's record only while its file is there.
  const sessionFile = join(scratchDir("interrupt-seat-"), "session.jsonl");
  writeFileSync(sessionFile, "");
  let hung = options.hungOpenings ?? 0;
  const lateOpenings: (() => void)[] = [];
  const open = async (): Promise<ModelSession> => {
    if (hung > 0) {
      hung -= 1;
      await new Promise<void>((resolve) => lateOpenings.push(resolve));
    }
    const session = fakeSession();
    const closed = new Promise<void>((resolve) => closes.set(session, resolve));
    session.closed = () => closed;
    session.resume = () => ({ backend: "pi", sessionFile });
    session.abort = async (failure?: string) => {
      aborts.push(session);
      if (!options.answers) return;
      session.emitTurnFailed(failure ?? "Request was aborted.");
      session.resolveNextPrompt();
    };
    // Pi's own dispose waits for the run it aborts.
    session.dispose = vi.fn(() => {
      if (!session.isStreaming()) closes.get(session)?.();
    });
    session.letGoNow = () => {
      letGo.push(session);
      closes.get(session)?.();
    };
    sessions.push(session);
    return session;
  };
  const f = setup({
    now: () => Date.now(),
    piSeat: async (spec) =>
      watcher
        .factory({ backend: "pi", controlProfile: fakeSession().controlProfile, open })
        .open(spec),
    ...options.setup,
  });
  const at = (index: number): FakeSession => {
    const session = sessions.at(index);
    if (!session) throw new Error(`no session ${index}`);
    return session;
  };
  const press = async (id = f.agent.stop.interruptible()?.id ?? "nothing runs") => {
    const pressed = f.agent.stop.interrupt(id);
    await vi.advanceTimersByTimeAsync(STOP_WAIT_MS);
    const result = await pressed;
    await tick();
    await tick();
    return result;
  };
  const finish = async (text = "Noted.") => {
    at(-1).emitTurnEnd(text);
    at(-1).resolveNextPrompt();
    await tick();
    await tick();
  };
  const minutes = async (count: number) => {
    for (let minute = 0; minute < count; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      for (const run of [...ticks]) run(Date.now());
    }
  };
  const lane = new InboxStore(f.db);
  const waiting = () =>
    lane
      .allFor(FIRSTMATE_RECIPIENT)
      .flatMap(({ facts }) =>
        facts?.kind === "captain-turn" && facts.interrupted ? [facts.interrupted] : [],
      );
  const askId = () => f.tasks.capture.listOpenAsks()[0]?.id ?? "no open message";
  /** The reply line beside the captain's newest message, as the window reads it. */
  const reply = () => f.tasks.capture.lastTurn()?.reply;
  const served = () => sessions.flatMap((session) => session.prompts);
  const busy = () =>
    f.events.flatMap((event) => (event.type === "firstmate_state" ? [event.busy] : [])).at(-1);
  return {
    ...f,
    sessions,
    sessionFile,
    letGo,
    aborts,
    lateOpenings,
    at,
    press,
    finish,
    minutes,
    lane,
    waiting,
    askId,
    reply,
    served,
    busy,
    close: (session: FakeSession) => closes.get(session)?.(),
  };
}

/** Whether the input delivers these words, rather than the context naming them. */
const delivers = (input: string, words: string): boolean =>
  (parseServedInput(input) ?? []).some(
    (segment) => segment.kind !== "context" && segment.body.includes(words),
  );

const ASKED = "start the next batch now";
const COMMAND_ANSWER = "The answer you were told to wait for";

/** The first mate's own command, which runs until `answer`. */
function heldCommand(f: ReturnType<typeof app>) {
  const answers: (() => void)[] = [];
  const value = { repoId: "infinitary", control: "start-now" };
  f.agent.bindAppDispatch(async (channel) => {
    if (channel !== "inf:repos:batch-control") return [] as never;
    await new Promise<void>((answer) => answers.push(answer));
    f.agent.appActionRecorded("op-1", "project-batch-control", value);
    return { outcome: "started" } as never;
  });
  return {
    run: () => {
      const tool = f.specs[0]?.tools.find(({ name }) => name === "app_change");
      if (!tool) throw new Error("the first mate holds no app_change");
      return tool.run({ action: "project-batch-control", value, evidence: ASKED }, undefined);
    },
    answer: async () => {
      expect(answers).toHaveLength(1);
      answers[0]?.();
      await tick();
      await tick();
    },
  };
}

const toolStart = {
  type: "tool_start",
  taskId: "firstmate",
  callId: "t1",
  toolName: "bash",
} as const;


// ---- the live proof ----
let started = 0;
const at = () => `+${((Date.now() - started) / 1000).toFixed(1)}s`;
const go = (id: string, title: string) => {
  started = Date.now();
  scenario(id, title);
};
const act = (text: string) => say(`  ${at()} ${text}`);
/** The words an input delivers, whole, as the model is sent them. */
const show = (label: string, input: string | undefined) => {
  say(`  ${at()} ${label}:`);
  const segments = parseServedInput(input ?? "") ?? [];
  if (!segments.length) say(`      | ${input ?? "(nothing served)"}`);
  for (const segment of segments) {
    if (segment.kind === "context") say(`      [context, ${segment.body.length} characters, left out here]`);
    else for (const line of segment.body.split("\n")) say(`      [${segment.kind}] ${line}`);
  }
};
const told = (input: string | undefined) => delivers(input ?? "", BY_HAND);
/** The line comes before everything else the input delivers. */
const first = (input: string | undefined) =>
  ((parseServedInput(input ?? "") ?? []).find((s) => s.kind !== "context")?.body ?? "").includes(BY_HAND);
const count = (f: ReturnType<typeof app>, words: string, from = 0) =>
  f.sessions.slice(from).flatMap((s) => s.prompts.concat(s.steers)).filter((i) => delivers(i, words)).length;
const timedPress = async (f: ReturnType<typeof app>) => {
  const from = Date.now();
  let ended = -1;
  const id = f.agent.stop.interruptible()?.id ?? "nothing runs";
  act("the captain interrupts");
  const pressed = f.agent.stop.interrupt(id).then((r) => {
    ended = (Date.now() - from) / 1000;
    return r;
  });
  for (let step = 0; step < 60 && ended < 0; step += 1) await vi.advanceTimersByTimeAsync(100);
  const result = await pressed;
  await tick();
  await tick();
  act(`the press answered "${result}" after ${ended} s`);
  return { result, ended };
};
const health = (f: ReturnType<typeof app>) => {
  const seat = (f.agent as unknown as { seat: { runawayStreak: number; runawayRefused: boolean } }).seat;
  return {
    failureCards: f.cards().filter((c) => c.id === FIRSTMATE_FAILURE_CARD_ID).length,
    outage: f.lane.outage(FIRSTMATE_RECIPIENT).failures,
    refusals: f.lane.laneRefusals.inARow(FIRSTMATE_RECIPIENT, "Request was aborted."),
    runawayStreak: seat.runawayStreak,
    runawayRefused: seat.runawayRefused,
    failedEvents: f.events.filter((e) => e.type === "turn_failed").length,
    backoffs: f.lane.allFor(FIRSTMATE_RECIPIENT).filter((r) => r.nextAttemptAt !== null).length,
  };
};
const HEALTHY = { failureCards: 0, outage: 0, refusals: 0, runawayStreak: 0, runawayRefused: false, failedEvents: 0, backoffs: 0 };

it("closed-and-opening", async () => {
  go("closed-and-opening", "a session that closed with its turn still open");
  let f = app();
  await f.agent.converse(MESSAGE);
  f.close(f.at(0));
  await tick();
  must("the first mate still reads busy after its session closed", f.agent.isBusy(), true);
  let p = await timedPress(f);
  must("ended within 5 seconds", p.ended >= 0 && p.ended <= 5.1, true);
  must("busy", f.busy(), false);
  await f.agent.converse("are you there?");
  await tick();
  must("the next message runs on the newer session", f.at(1).prompts.length, 1);
  show("served", f.at(1).prompts[0]);
  f.agent.dispose();

  go("closed-and-opening", "a conversation that is still opening, whose opening lands after the next turn is serving");
  f = app({ hungOpenings: 1 });
  void f.agent.converse(MESSAGE);
  await vi.waitFor(() => expect(f.lateOpenings).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(20_000);
  act("the opening has hung for 20 seconds");
  p = await timedPress(f);
  must("ended within 5 seconds", p.ended >= 0 && p.ended <= 5.1, true);
  must("what waits for Try again", f.waiting(), [{ on: "opening", seconds: 20, turnSeconds: 20 }]);
  await f.agent.converse("are you there?");
  await tick();
  show("the next turn is served", f.at(0).prompts[0]);
  f.lateOpenings[0]?.();
  await tick();
  act("the stopped opening lands late");
  must("prompts the late conversation was sent", f.at(1).prompts.length, 0);
  must("the late conversation was let go", vi.mocked(f.at(1).dispose).mock.calls.length > 0, true);
  await f.finish();
  must("prompts on the serving session", f.at(0).prompts.length, 1);
  f.agent.dispose();

  go("closed-and-opening", "an opening nobody stops, for 5 minutes");
  f = app({ hungOpenings: 1 });
  void f.agent.converse(MESSAGE);
  await vi.waitFor(() => expect(f.lateOpenings).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(OPENING_LIMIT_MS - 1_000);
  act("one second before the limit");
  must("cards", f.cards().map((c) => c.id), []);
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.waitFor(() => expect(f.cards()).toHaveLength(1));
  act("at the limit");
  must("cards", f.cards().map((c) => c.id), [FIRSTMATE_FAILURE_CARD_ID]);
  say(`      card: ${f.cards()[0]?.title}`);
  f.agent.dispose();

  go("closed-and-opening", "a press after a deletion of the conversation has begun");
  f = app({ hungOpenings: 1 });
  void f.agent.converse(MESSAGE);
  await vi.waitFor(() => expect(f.lateOpenings).toHaveLength(1));
  const removals = async () => {
    for (let turn = 0; turn < 20; turn += 1) await rm(scratchDir("proof-purge-"), { recursive: true });
  };
  let deleted = false;
  const purge = f.agent.reset().then((left) => {
    deleted = true;
    return left;
  });
  await removals();
  act("the deletion has begun and waits");
  must("the deletion is over", deleted, false);
  void f.agent.stop.interrupt(f.agent.stop.interruptible()?.id ?? "nothing opens");
  await removals();
  act("the captain interrupted the opening");
  mkdirSync(f.paths.firstmateClaudeDir, { recursive: true });
  const copy = join(f.paths.firstmateClaudeDir, "last-copy.jsonl");
  writeFileSync(copy, "the last write");
  act("the stopped opening writes one last transcript copy, then ends");
  must("the copy is on disk", existsSync(copy), true);
  f.lateOpenings[0]?.();
  must("what the deletion could not remove", await purge, []);
  must("the copy is on disk after the deletion", existsSync(copy), false);
  f.agent.dispose();
}, 60_000);

it("message-waits", async () => {
  go("message-waits", "press, 30 minutes, restart, Try again");
  const before = app();
  await before.agent.converse(MESSAGE);
  const askId = before.askId();
  await timedPress(before);
  must("the line beside the message", before.reply(), { text: "Interrupted", interrupted: true });
  await before.minutes(30);
  before.agent.pokeInbox();
  await tick();
  act("30 minutes later");
  must("times the message was served", count(before, MESSAGE), 1);
  before.agent.dispose();
  const f = app({ setup: { db: before.db } });
  f.agent.pokeInbox();
  await tick();
  await tick();
  await f.minutes(30);
  act("the app restarted, and 30 more minutes passed");
  must("times served since the restart", count(f, MESSAGE), 0);
  must("the line beside the message", f.reply(), { text: "Interrupted", interrupted: true });
  must("Try again", f.agent.stop.tryAgain(askId), true);
  must("Try again a second time", f.agent.stop.tryAgain(askId), false);
  await tick();
  must("times served since the restart", count(f, MESSAGE), 1);
  await f.finish();
  await f.minutes(30);
  act("the turn ended, and 30 minutes passed");
  must("times served since the restart", count(f, MESSAGE), 1);
  must("rows left waiting", f.lane.allFor(FIRSTMATE_RECIPIENT).length, 0);
  must("Try again after it was served", f.agent.stop.tryAgain(askId), false);
  f.agent.dispose();

  go("message-waits", "a message taken back while it waits");
  const g = app();
  await g.agent.converse(MESSAGE);
  const taken = g.askId();
  await timedPress(g);
  act(`the captain takes the message back: ${JSON.stringify(g.agent.takeBack(taken))}`);
  must("Try again on it", g.agent.stop.tryAgain(taken), false);
  await g.minutes(5);
  must("times it was served after the press", count(g, MESSAGE, 1), 0);
  g.agent.dispose();

  go("message-waits", "a message nothing interrupted");
  const h = app();
  await h.agent.converse(MESSAGE);
  must("Try again on it", h.agent.stop.tryAgain(h.askId()), false);
  await h.finish();
  must("times it was served", count(h, MESSAGE), 1);
  h.agent.dispose();
}, 60_000);

it("next-turn-told", async () => {
  const stuck = async () => {
    const f = app();
    await f.agent.converse(MESSAGE);
    await vi.advanceTimersByTimeAsync(60_000);
    f.at(0).emit(toolStart);
    act("the turn starts its tool bash, which hangs");
    await vi.advanceTimersByTimeAsync(240_000);
    return f;
  };
  const LINE =
    "[fm-op] The captain interrupted your last turn by hand, likely because it was stuck on a tool or something else. It was on your tool call bash, which had run for 4 minutes. The whole turn had run for 5 minutes. Avoid getting stuck again";
  go("next-turn-told", "the next message after a tool that hung for 4 minutes");
  const f = await stuck();
  await timedPress(f);
  await f.agent.converse("are you there?");
  await tick();
  show("the next turn is served", f.at(1).prompts[0]);
  must("holds the whole line", delivers(f.at(1).prompts[0] ?? "", LINE), true);
  must("the line comes first", first(f.at(1).prompts[0]), true);
  await f.finish();
  await f.agent.converse("and now?");
  await tick();
  show("the turn after that is served", f.at(1).prompts[1]);
  must("holds the line again", told(f.at(1).prompts[1]), false);
  f.agent.dispose();

  go("next-turn-told", "a restart between the interrupt and the next message");
  const before = await stuck();
  const waiting = before.askId();
  await timedPress(before);
  before.agent.dispose();
  const r = app({ setup: { db: before.db } });
  act("the app restarted");
  await r.agent.converse("are you there?");
  await tick();
  show("the next turn is served", r.at(0).prompts[0]);
  must("holds the whole line", delivers(r.at(0).prompts[0] ?? "", LINE), true);
  must("the line comes first", first(r.at(0).prompts[0]), true);
  await r.finish();
  must("Try again on the message that waited", r.agent.stop.tryAgain(waiting), true);
  await tick();
  show("Try again is served", r.at(-1).prompts.at(-1));
  must("holds the whole line", delivers(r.at(-1).prompts.at(-1) ?? "", LINE), true);
  must("the line comes first", first(r.at(-1).prompts.at(-1)), true);
  r.agent.dispose();

  go("next-turn-told", "Try again as the very next turn");
  const t = await stuck();
  const ask = t.askId();
  await timedPress(t);
  must("Try again", t.agent.stop.tryAgain(ask), true);
  await tick();
  show("Try again is served", t.at(1).prompts[0]);
  must("holds the whole line", delivers(t.at(1).prompts[0] ?? "", LINE), true);
  must("the line comes first", first(t.at(1).prompts[0]), true);
  must("holds the message", delivers(t.at(1).prompts[0] ?? "", MESSAGE), true);
  must("thinking levels of the first try", t.at(0).thinkingLevels, ["medium"]);
  must("thinking levels of Try again", t.at(1).thinkingLevels, ["medium"]);
  t.agent.dispose();

  const crowd = (g: ReturnType<typeof app>) => {
    for (let update = 0; update <= TURN_ROWS; update += 1)
      g.lane.enqueueWake(FIRSTMATE_RECIPIENT, `[fm-op] update ${update} is in`, "agent");
    act(`${TURN_ROWS + 1} updates wait behind the turn; one turn takes ${TURN_ROWS}`);
  };
  const numbers = (input: string | undefined) =>
    Array.from({ length: TURN_ROWS + 1 }, (_, n) => n).filter((n) => delivers(input ?? "", `update ${n} is in`)).length;
  go("next-turn-told", "21 updates waiting, and the app starts the next turn");
  const c = app({ setup: { coalesceMs: WAKE_COALESCE_MS } });
  await c.agent.converse(MESSAGE);
  crowd(c);
  await timedPress(c);
  show("the turn the updates start is served", c.at(1).prompts[0]);
  must("updates that wait", TURN_ROWS + 1, 21);
  must("the line comes first", first(c.at(1).prompts[0]), true);
  act(`updates in this turn: ${numbers(c.at(1).prompts[0])}`);
  await c.finish();
  await c.finish();
  const all = Array.from({ length: 21 }, (_, n) => count(c, `update ${n} is in`));
  must("times each of the 21 updates was served in the end", all, Array(21).fill(1));
  must("times the line was served", count(c, BY_HAND), 1);
  c.agent.dispose();

  go("next-turn-told", "21 updates waiting, and the captain's new message starts the next turn");
  const l = app({ answers: true, setup: { coalesceMs: WAKE_COALESCE_MS } });
  await l.agent.converse(MESSAGE);
  crowd(l);
  act("the captain interrupts, and the session answers its stop at once");
  await l.agent.stop.interrupt(l.agent.stop.interruptible()?.id ?? "nothing runs");
  must("turns started by the app so far", l.sessions.length, 1);
  await l.agent.converse("are you there?");
  await tick();
  show("the turn the message starts is served", l.at(1).prompts[0]);
  must("holds the new message", delivers(l.at(1).prompts[0] ?? "", "are you there?"), true);
  must("the line comes first", first(l.at(1).prompts[0]), true);
  l.agent.dispose();
}, 60_000);

it("next-turn-alone", async () => {
  go("next-turn-alone", "a card's choice, served again");
  const f = app();
  const card = f.supervisor.addFirstmateCard({
    title: "The work is blocked",
    body: "<p>Try another model?</p>",
    actions: [{ id: "premium", label: "Try an on demand model", default: true }],
  });
  f.supervisor.cardActions.act(card, "premium");
  await tick();
  show("the choice's turn is served", f.at(0).prompts[0]);
  await timedPress(f);
  show("the very next turn is served", f.at(1).prompts[0]);
  must("holds the choice", delivers(f.at(1).prompts[0] ?? "", 'Choice on card "The work is blocked"'), true);
  must("holds the line", told(f.at(1).prompts[0]), true);
  await f.finish();
  await f.agent.converse("and now?");
  await tick();
  must("a later turn holds the line", told(f.at(-1).prompts.at(-1)), false);
  must("times the line was served", count(f, BY_HAND), 1);
  f.agent.dispose();

  go("next-turn-alone", "the one retry of a missing answer");
  const g = app({ setup: { silent: true } });
  await g.agent.converse(MESSAGE);
  await g.finish();
  show("the retry is served", g.at(0).prompts[1]);
  await timedPress(g);
  show("the very next turn is served", g.at(1).prompts[0]);
  must("holds the line", told(g.at(1).prompts[0]), true);
  await g.finish();
  must("times the line was served", count(g, BY_HAND), 1);
  g.agent.dispose();

  go("next-turn-alone", "a command's answer another message waits on");
  const h = app();
  const command = heldCommand(h);
  await h.agent.converse(ASKED);
  const called = command.run();
  await vi.advanceTimersByTimeAsync(COMMAND_WAIT_MS);
  await called;
  await h.finish();
  await h.agent.converse(MESSAGE);
  await timedPress(h);
  must("turns after the press, before the answer", h.sessions.length, 1);
  await command.answer();
  act("the command answers");
  show("the very next turn is served", h.at(1).prompts[0]);
  must("holds the answer", delivers(h.at(1).prompts[0] ?? "", COMMAND_ANSWER), true);
  must("holds the line", told(h.at(1).prompts[0]), true);
  await h.finish();
  must("times the line was served", count(h, BY_HAND), 1);
  h.agent.dispose();
}, 60_000);

it("late-answer-leaves-message", async () => {
  go("late-answer-leaves-message", "the stopped command answers while its message, the newest one, waits");
  const f = app({ setup: { silent: true } });
  const command = heldCommand(f);
  await f.agent.converse(ASKED);
  const askId = f.askId();
  const called = command.run();
  await vi.advanceTimersByTimeAsync(0);
  act("the turn's command is running");
  await timedPress(f);
  await called;
  await command.answer();
  act("the command answers");
  show("the answer is served", f.at(1).prompts[0]);
  must("holds the answer", delivers(f.at(1).prompts[0] ?? "", COMMAND_ANSWER), true);
  await f.finish("The batch started.");
  act('the model said only "The batch started."');
  const ask = f.tasks.capture.getAsk(askId);
  must("the line beside the message", f.reply(), { text: "Interrupted", interrupted: true });
  must("the message's saved state", { delivery: ask?.delivery, answeredAt: ask?.answeredAt }, { delivery: "held", answeredAt: null });
  must("lane rows", f.lane.allFor(FIRSTMATE_RECIPIENT).length, 1);
  must("turns since the press", f.at(1).prompts.length, 1);
  must("Try again", f.agent.stop.tryAgain(askId), true);
  await tick();
  const after = f.sessions.slice(1).flatMap((s) => s.prompts).slice(1);
  show("Try again is served", after[0]);
  must("holds the message", delivers(after[0] ?? "", ASKED), true);
  must("turns Try again started", after.length, 1);
  f.agent.dispose();
}, 60_000);

it("not-a-failure", async () => {
  go("not-a-failure", "four presses in a row, with a crewmate's task in the record");
  const f = app({ setup: { seedTasks: [{ id: "t1", title: "Ship the docs", status: "idle" }] } });
  const crew = () => JSON.stringify([f.tasks.get("t1"), f.tasks.timeline("t1")]);
  const crewBefore = crew();
  for (let round = 0; round < 4; round += 1) {
    await f.agent.converse(`${MESSAGE} ${round}`);
    await tick();
    await timedPress(f);
    must(`counts after press ${round + 1}`, health(f), HEALTHY);
  }
  must("what the turn listener heard", f.turns, Array.from({ length: 4 }, () => ({ trigger: "captain", failed: false })));
  must("the crewmate's task and its history are unchanged", crew() === crewBefore, true);
  await f.agent.converse("are you there?");
  await tick();
  must("a fifth message is served", delivers(f.at(-1).prompts.at(-1) ?? "", "are you there?"), true);
  f.agent.dispose();

  go("not-a-failure", "a press on a turn that already hit its own time limit");
  const g = app();
  await g.agent.converse(MESSAGE);
  await g.minutes(90);
  act(`the app sent ${g.aborts.length} stop at the turn's limit, and the turn ignored it`);
  must("stops", g.aborts.length, 1);
  await timedPress(g);
  must("counts", health(g), HEALTHY);
  must("what the turn listener heard", g.turns, [{ trigger: "captain", failed: false }]);
  must("busy", g.busy(), false);
  g.agent.dispose();
}, 60_000);

it("only-a-press", async () => {
  go("only-a-press", "a turn that ignores its limit, left alone for 90 minutes");
  const f = app();
  await f.agent.converse(MESSAGE);
  for (let part = 0; part < 9; part += 1) {
    await f.minutes(10);
    act(`stops sent ${f.aborts.length}, sessions let go ${f.letGo.length}, busy ${f.agent.isBusy()}, cards ${JSON.stringify(f.cards().map((c) => c.id))}`);
  }
  must("stops, sessions let go, busy, messages held", [f.aborts.length, f.letGo.length, f.agent.isBusy(), f.waiting().length], [1, 0, true, 0]);
  await timedPress(f);
  must("busy after the press", f.busy(), false);
  f.agent.dispose();

  go("only-a-press", "a slow turn that works for 16 minutes, then a press for it after it ended");
  const g = app();
  await g.agent.converse(MESSAGE);
  const id = g.agent.stop.interruptible()?.id ?? "";
  await vi.advanceTimersByTimeAsync(6_000);
  act("past the 5 second mark with no press");
  must("busy, stops, sessions let go", [g.agent.isBusy(), g.aborts.length, g.letGo.length], [true, 0, 0]);
  for (let step = 0; step < 4; step += 1) {
    await g.minutes(4);
    g.at(0).emit({ type: "request_started" });
  }
  act("16 minutes of slow work");
  must("busy, stops, sessions let go", [g.agent.isBusy(), g.aborts.length, g.letGo.length], [true, 0, 0]);
  await g.finish();
  await g.agent.converse("are you there?");
  await tick();
  must("a press that names the ended turn", await g.agent.stop.interrupt(id), "over");
  must("the running turn goes on: busy, stops, held", [g.agent.isBusy(), g.aborts.length, g.waiting().length], [true, 0, 0]);
  g.agent.dispose();
}, 60_000);

it("fault-frees", async () => {
  const locked = () => {
    throw new Error("the record is locked");
  };
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const logged = () => warned.mock.calls.filter((c) => c.map(String).join(" ").includes("the record is locked")).length;
  go("fault-frees", "the record keeping fails at the end of three turns in a row");
  const f = app();
  const fault = vi.spyOn(InboxStore.prototype, "endOutage").mockImplementation(locked);
  for (let round = 0; round < 3; round += 1) {
    await f.agent.converse(`${MESSAGE} ${round}`);
    await tick();
    const seen = logged();
    await f.finish();
    must(`turn ${round + 1}: busy, and the fault is in the log`, [f.agent.isBusy(), logged() > seen], [false, true]);
  }
  fault.mockRestore();
  say(`      log: ${warned.mock.calls.map((c) => c.map(String).join(" ").split("\n")[0]).find((l) => l?.includes("locked"))}`);
  await f.agent.converse("are you there?");
  await tick();
  must("a later turn runs", delivers(f.at(-1).prompts.at(-1) ?? "", "are you there?"), true);
  f.agent.dispose();

  go("fault-frees", "the record keeping fails at the end of two interrupted turns in a row");
  const g = app();
  const broken = vi.spyOn(g.settings, "setFirstmateInterrupted").mockImplementation(locked);
  await g.agent.converse(MESSAGE);
  g.at(0).holdSteers();
  await g.agent.converse("mind the anchor");
  let seen = logged();
  await timedPress(g);
  must("first press: busy, fault logged, messages held", [g.agent.isBusy(), logged() > seen, g.waiting().length], [false, true, 1]);
  await vi.advanceTimersByTimeAsync(INBOX_GRACE_MS);
  g.agent.pokeInbox();
  await tick();
  must("the unread message is served later", count(g, "mind the anchor", 1), 1);
  seen = logged();
  await timedPress(g);
  must("second press: busy, fault logged, messages held", [g.agent.isBusy(), logged() > seen, g.waiting().length], [false, true, 2]);
  broken.mockRestore();
  await g.agent.converse("are you there?");
  await tick();
  must("a later turn runs", delivers(g.at(-1).prompts.at(-1) ?? "", "are you there?"), true);
  await g.finish();
  must("times the held message was served by itself", count(g, MESSAGE, 1), 0);
  g.agent.dispose();
  warned.mockRestore();
}, 60_000);
