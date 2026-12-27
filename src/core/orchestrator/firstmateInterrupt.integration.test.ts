import { must, say, scenario } from "../../../tests/helpers/proofSay";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, expect, it, vi } from "vitest";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { CLAUDE_SEAT_MODEL, claudeFlagship } from "../../../tests/helpers/claudeFlagship";
import { setup } from "../../../tests/helpers/firstmateHarness";
import { PI_CONTRACT_MODEL, piContractModels } from "../../../tests/helpers/piContractWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type SDKUserMessage,
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { encodeClaudeProjectDir } from "../claude/claudeTranscript";
import { catalogRefreshesSettled, createModelRuntime } from "../pi/modelRuntime";
import { createPiSessionFactory } from "../pi/session";
import { BoundsWatcher } from "../session/bounds";
import { boundTool } from "../session/tools";

/*
 * The captain's ask of 2026-12-27 and INF-19806's approved piece "end-turn":
 * an interrupt ends the first mate's turn even when it ignores its stop, and
 * the same conversation goes on. Here on the app's real session code: Pi over
 * a local server, and Claude over a scripted client.
 */

const MESSAGE = "look into the gauge";
const NEXT = "are you there?";
const BY_HAND = "The captain interrupted your last turn by hand";

let api: StubApi | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await scriptedRecordsFlushed();
  await catalogRefreshesSettled();
  await api?.close();
  api = undefined;
});

const watcher = () => new BoundsWatcher({ now: () => Date.now(), register: () => () => {} });
const until = (fact: () => void) => vi.waitFor(fact, { timeout: 5_000, interval: 5 });

/** The first mate on a real Pi session, with one tool of its own that returns only when told. */
async function onPi() {
  const stub = await startStubApi();
  api = stub;
  const modelsPath = piContractModels(stub);
  const runtime = await createModelRuntime({
    authPath: join(modelsPath, "..", "auth.json"),
    modelsPath,
    catalogBaseUrl: stub.url,
  });
  const root = scratchDir("interrupt-pi-");
  const cwd = join(root, "home");
  mkdirSync(cwd);
  const factory = watcher().factory(createPiSessionFactory({ agentDir: join(root, "pi") }));
  const returns: (() => void)[] = [];
  const f = setup({
    now: () => Date.now(),
    piSeat: (spec) =>
      factory.open({
        ...spec,
        cwd,
        binding: { backend: "pi", runtime },
        model: PI_CONTRACT_MODEL,
        tools: [
          ...spec.tools,
          boundTool({
            name: "stuck",
            label: "Stuck",
            description: "Returns only when the test says.",
            parameters: Type.Object({}),
            run: () =>
              new Promise<{ text: string }>((resolve) =>
                returns.push(() => resolve({ text: "the late answer" })),
              ),
          }),
        ],
      }),
  });
  const file = () => String(f.settings.getFirstmateSessionFile());
  const words = (at: number) => JSON.stringify(stub.requests[at]?.body.messages ?? []);
  return { f, stub, returns, file, words };
}

it("ends a hung model request on Pi, and the next turn goes on in the same conversation", async () => {
  const w = await onPi();
  w.stub.answer((request, res) => {
    if (request.n > 1) answerText(request, res, "Here.");
  });
  await w.f.agent.converse(MESSAGE);
  await until(() => expect(w.stub.requests).toHaveLength(1));
  const file = w.file();
  expect(await w.f.agent.stop.interrupt(w.f.agent.stop.interruptible()?.id ?? "")).toBe(
    "interrupted",
  );
  expect(w.f.agent.isBusy()).toBe(false);
  await w.f.agent.converse(NEXT);
  await until(() => expect(w.stub.requests).toHaveLength(2));
  await until(() => expect(w.f.agent.isBusy()).toBe(false));
  expect(w.file()).toBe(file);
  expect(w.words(1)).toContain(NEXT);
  expect(w.words(1)).toContain("It had waited on the model's reply for");
  // The conversation still holds the message the stopped turn read.
  expect(w.words(1)).toContain(MESSAGE);
  w.f.agent.dispose();
});

it("ends a tool that ignores its stop on Pi, whose late return writes nothing to the conversation", async () => {
  const w = await onPi();
  w.stub.answer((request, res) => {
    if (request.n > 1) return answerText(request, res, "Here.");
    beginAnthropicStream(res, 42, request.n);
    writeAnthropicToolUse(res, 0, { id: "toolu_1", name: "stuck", args: {} });
    finishAnthropicStream(res, "tool_use", 7);
  });
  await w.f.agent.converse(MESSAGE);
  await until(() => expect(w.returns).toHaveLength(1));
  const file = w.file();
  expect(await w.f.agent.stop.interrupt(w.f.agent.stop.interruptible()?.id ?? "")).toBe(
    "interrupted",
  );
  expect(w.f.agent.isBusy()).toBe(false);
  await w.f.agent.converse(NEXT);
  await until(() => expect(w.stub.requests).toHaveLength(2));
  await until(() => expect(w.f.agent.isBusy()).toBe(false));
  expect(w.words(1)).toContain(BY_HAND);
  expect(w.words(1)).toContain("your tool call stuck, which had run for");
  const settled = readFileSync(file, "utf8");
  w.returns[0]?.();
  for (let turn = 0; turn < 20; turn += 1) await new Promise((next) => setImmediate(next));
  expect(readFileSync(file, "utf8")).toBe(settled);
  expect(settled).not.toContain("the late answer");
  expect(w.stub.requests).toHaveLength(2);
  w.f.agent.dispose();
}, 30_000);

it("ends a Claude client that ignores its stop before the same conversation opens again", async () => {
  // Only the waits are the test's: the session's own files are real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const handed: SDKUserMessage[] = [];
  const configDir = scratchDir("interrupt-claude-");
  const script = scriptedClaudeQuery({
    onInput: (input) => {
      handed.push(input);
      // The client's own transcript, without which no conversation can go on.
      const { cwd, sessionId } = script.harness().options;
      if (!cwd || !sessionId) return;
      const dir = join(configDir, "projects", encodeClaudeProjectDir(cwd));
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${sessionId}.jsonl`),
        `${JSON.stringify({ type: "user", uuid: input.uuid, sessionId, message: input.message })}\n`,
      );
    },
    ignoresEndOfInput: true,
  });
  const claude = watcher().factory(scriptedClaudeFactory({ configDir, query: script.factory }));
  const alive: number[] = [];
  const f = setup({
    now: () => Date.now(),
    flagship: claudeFlagship(),
    availableModels: () => [CLAUDE_SEAT_MODEL],
    claudeSeat: (spec) => {
      alive.push(script.attachments.filter((client) => !client.closed()).length);
      return claude.open(spec);
    },
  });
  await f.agent.converse(MESSAGE);
  await until(() => expect(handed).toHaveLength(1));
  const first = script.harness();
  first.emit({ type: "system", subtype: "session_state_changed", state: "running" });
  const pressed = f.agent.stop.interrupt(f.agent.stop.interruptible()?.id ?? "");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await pressed).toBe("interrupted");
  expect(first.interrupts()).toBeGreaterThan(0);
  expect(first.closed()).toBe(true);

  await f.agent.converse(NEXT);
  await until(() => expect(handed).toHaveLength(2));
  expect(alive).toEqual([0, 0]);
  expect(script.attachments).toHaveLength(2);
  expect(first.options.sessionId).toEqual(expect.any(String));
  expect(script.harness().options.resume).toBe(first.options.sessionId);
  const next = JSON.stringify(handed[1]?.message.content);
  expect(next).toContain(NEXT);
  expect(next).toContain(BY_HAND);
  f.agent.dispose();
});

// ---- the live proof, on the real clock ----
const pressTimed = async (f: ReturnType<typeof setup>) => {
  const from = Date.now();
  const result = await f.agent.stop.interrupt(f.agent.stop.interruptible()?.id ?? "nothing runs");
  const ms = Date.now() - from;
  say(`  the captain interrupts: "${result}" after ${ms} ms, busy ${f.agent.isBusy()}`);
  must("ended within about 5 seconds", ms < 5_600, true);
  must("busy", f.agent.isBusy(), false);
};
const lineIn = (text: string) => text.match(/The captain interrupted your last turn by hand.{0,330}/)?.[0] ?? "(no line)";

it("pi-hung-turn", async () => {
  scenario("pi-hung-turn", "a model request that never answers (real Pi session, local server, real clock)");
  let w = await onPi();
  w.stub.answer((request, res) => {
    if (request.n > 1) answerText(request, res, "Here.");
  });
  await w.f.agent.converse(MESSAGE);
  await until(() => expect(w.stub.requests).toHaveLength(1));
  let file = w.file();
  say("  the request reached the server, which never answers");
  await new Promise((r) => setTimeout(r, 3_000));
  must("busy after 3 seconds", w.f.agent.isBusy(), true);
  await pressTimed(w.f);
  await w.f.agent.converse(NEXT);
  await until(() => expect(w.stub.requests).toHaveLength(2));
  await until(() => expect(w.f.agent.isBusy()).toBe(false));
  must("the second turn uses the same saved conversation", w.file() === file, true);
  must("its request still holds the first message", w.words(1).includes(MESSAGE), true);
  must("its request holds the next message", w.words(1).includes(NEXT), true);
  say(`      the request says: ${lineIn(w.words(1))}`);
  must("its request holds the line", w.words(1).includes(BY_HAND), true);
  w.f.agent.dispose();
  await catalogRefreshesSettled();
  await api?.close();
  api = undefined;

  scenario("pi-hung-turn", "a tool that ignores its stop, so its prompt never settles (real Pi session, real clock)");
  w = await onPi();
  w.stub.answer((request, res) => {
    if (request.n > 1) return answerText(request, res, "Here.");
    beginAnthropicStream(res, 42, request.n);
    writeAnthropicToolUse(res, 0, { id: "toolu_1", name: "stuck", args: {} });
    finishAnthropicStream(res, "tool_use", 7);
  });
  await w.f.agent.converse(MESSAGE);
  await until(() => expect(w.returns).toHaveLength(1));
  file = w.file();
  say("  the tool runs and does not return");
  await new Promise((r) => setTimeout(r, 3_000));
  await pressTimed(w.f);
  await w.f.agent.converse(NEXT);
  await until(() => expect(w.stub.requests).toHaveLength(2));
  await until(() => expect(w.f.agent.isBusy()).toBe(false));
  must("the second turn uses the same saved conversation", w.file() === file, true);
  say(`      the request says: ${lineIn(w.words(1))}`);
  must("its request names the tool", w.words(1).includes("your tool call stuck, which had run for"), true);
  const settled = readFileSync(file, "utf8");
  w.returns[0]?.();
  await new Promise((r) => setTimeout(r, 1_000));
  say("  the tool returns at last");
  must("the saved conversation is unchanged", readFileSync(file, "utf8") === settled, true);
  must("requests to the model", w.stub.requests.length, 2);
  w.f.agent.dispose();
}, 90_000);

for (const kind of ["says it is running, then ignores the interrupt", "says nothing at all", "is still attaching for a second turn"])
  it(`claude-hung-turn, a client that ${kind}`, async () => {
    scenario("claude-hung-turn", `a client that ${kind} (real Claude session code, stand-in client, real clock)`);
    const attaching = kind.startsWith("is still attaching");
    const configDir = scratchDir("proof-claude-");
    const handed: SDKUserMessage[] = [];
    const script = scriptedClaudeQuery({
      onInput: (input, emit) => {
        handed.push(input);
        const { cwd, sessionId } = script.harness().options;
        if (cwd && sessionId) {
          const dir = join(configDir, "projects", encodeClaudeProjectDir(cwd));
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ type: "user", uuid: input.uuid, sessionId, message: input.message })}\n`);
        }
        if (attaching && handed.length === 1) {
          emit({ type: "system", subtype: "session_state_changed", state: "running" });
          emit({ type: "user", isReplay: true, uuid: input.uuid, message: input.message, parent_tool_use_id: null });
          emit({ type: "result", subtype: "success", is_error: false, result: "Aye.", total_cost_usd: 0, modelUsage: {} });
          emit({ type: "system", subtype: "session_state_changed", state: "idle" });
        } else if (kind.startsWith("says it")) emit({ type: "system", subtype: "session_state_changed", state: "running" });
      },
      ignoresEndOfInput: true,
    });
    const late: (() => void)[] = [];
    let hang = false;
    const claude = watcher().factory(
      scriptedClaudeFactory({
        configDir,
        query: script.factory,
        accessSettings: () => (hang ? new Promise((r) => late.push(() => r({} as never))) : Promise.resolve({} as never)),
      }),
    );
    const alive: number[] = [];
    const f = setup({
      now: () => Date.now(),
      flagship: claudeFlagship(),
      availableModels: () => [CLAUDE_SEAT_MODEL],
      claudeSeat: (spec) => {
        alive.push(script.attachments.filter((client) => !client.closed()).length);
        return claude.open(spec);
      },
    });
    await f.agent.converse(MESSAGE);
    await until(() => expect(handed).toHaveLength(1));
    const id = script.harness().options.sessionId;
    if (attaching) {
      await until(() => expect(f.agent.isBusy()).toBe(false));
      say("  a first turn ran and ended; then its client exits, so the next message has to attach again");
      script.harness().end();
      await new Promise((r) => setTimeout(r, 200));
      hang = true;
      await f.agent.converse("count the lanterns");
      await until(() => expect(late).toHaveLength(1));
      hang = false;
    }
    await new Promise((r) => setTimeout(r, 1_000));
    const before = script.attachments.length;
    const inputs = handed.length;
    say(`  the turn is stuck; clients started so far: ${before}`);
    must("busy", f.agent.isBusy(), true);
    await pressTimed(f);
    must("clients alive after the press", script.attachments.filter((client) => !client.closed()).length, 0);
    await f.agent.converse(NEXT);
    await until(() => expect(handed).toHaveLength(inputs + 1));
    must("clients alive each time a conversation opened", alive, [0, 0]);
    if (attaching) {
      late[0]?.();
      await new Promise((r) => setTimeout(r, 1_000));
      say("  the stopped attach finishes late");
    }
    must("clients alive now", script.attachments.filter((client) => !client.closed()).length, 1);
    must("clients started since the press", script.attachments.length - before, 1);
    say(`  first client's conversation ${id}; the new client resumes ${script.harness().options.resume}`);
    must("the new client resumes the first one's id", script.harness().options.resume === id && id !== undefined, true);
    const next = JSON.stringify(handed.at(-1)?.message.content);
    say(`      it is served: ${lineIn(next)}`);
    must("served the line and the next message", [next.includes(BY_HAND), next.includes(NEXT)], [true, true]);
    f.agent.dispose();
    for (const client of script.attachments) client.end();
  }, 60_000);
