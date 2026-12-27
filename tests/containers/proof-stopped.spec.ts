import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CLAUDE_CONTROL_PROFILE } from "../../src/core/claude/claudeQueryCore";
import { DevicePairing } from "../../src/core/devices/pairing";
import { helperWords } from "../../src/core/helper/words";
import { PI_CONTROL_PROFILE } from "../../src/core/pi/controlProfile";
import { couldNotStartOf, seedTask } from "../../src/core/tasks/seedTask";
import { git } from "../../src/core/workspace/git";
import { startMockProvider } from "../e2e/mockProvider";
import {
  endRunWork,
  homes,
  ME,
  pairings,
  providers,
  RUN_START_TIMEOUT_MS,
  THIS_MAC,
  user,
  work,
} from "../e2e/runWork";
import { claimedPort } from "../helpers/claimedPort";
import { startPlacedHome } from "../helpers/placedHome";
import { scratchDir } from "../helpers/scratchDirs";
import type { Scenario } from "../e2e/mockProvider";
import { browserShellMessages } from "../e2e/browserScript";
import { providerMessages } from "../e2e/providerRequest";
import { PLACED_REPORT, reading } from "./containerCrew";
import { containers, RUNTIME, runtimeEnv, startBystander } from "./runtime";

/**
 * The same work on another computer that runs work (docs/worker-environments.md,
 * "In the app"; INF-18976's goal: "it works on the home and every computer
 * that runs work, each reporting its runtimes as typed facts", and "a missing
 * runtime refuses the start, says what passes and never falls back to a
 * working copy"). The home's record and crew are in this process; the other
 * computer is the built app as its own process, on Claude's real client, so
 * its shell program, snapshot and working folder file are the client's own.
 * The model is a stand-in.
 */

const stoppedCrew =
  (answered: string[]): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const finished = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
    answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
    const steps = [
      { name: "bash", args: { command: "(while :; do echo beat >> /tmp/beats; sleep 0.1; done) & sleep 600", timeout: 3000 } },
      { name: "TaskStop", args: { task_id: /\(ID: (\w+)\)/.exec(finished[0] ?? "")?.[1] ?? "" } },
      { name: "bash", args: { command: 'sleep 3; echo "== first"; wc -l < /tmp/beats; sleep 2; echo "== second"; wc -l < /tmp/beats; echo "== end"' } },
      { name: "app_command", args: { command: `infinitary-task-axi report --text '${PLACED_REPORT}' --summary '${PLACED_REPORT}'` } },
    ];
    const next = steps[finished.length];
    return next ? { calls: [next] } : { text: "done" };
  };

test.afterEach(endRunWork);

const TASK = "t-inside";
const REFUSED = "t-refused";
/** Installed on the other computer and never answering, as when its service is off. */
const STOPPED = RUNTIME === "podman" ? "docker" : "podman";

test("a command the client stops leaves nothing running inside", async () => {
  test.setTimeout(6 * 60_000);
  const root = scratchDir("infinitary-placed-container-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  await git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  const identity = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];
  await git(website, ["add", "-A"]);
  await git(website, [...identity, "commit", "-q", "-m", "chore: start the website"]);
  await git(website, ["push", "--quiet", "origin", "HEAD:main"]);

  const answered: string[] = [];
  const model = await startMockProvider({ scenarios: [stoppedCrew(answered)] });
  providers.push(model);
  const me = user(model);
  const reached = { ...me.env, ...runtimeEnv() };
  const bin = scratchDir("infinitary-placed-stopped-");
  writeFileSync(join(bin, STOPPED), "#!/bin/sh\necho 'Cannot connect' >&2\nexit 125\n");
  chmodSync(join(bin, STOPPED), 0o755);
  const env = { ...reached, PATH: `${bin}:${reached.PATH ?? ""}` };

  const port = await claimedPort();
  const userData = scratchDir("infinitary-placed-home-");
  const pairing = new DevicePairing({
    dir: join(userData, "devices"),
    onProblem: () => {},
    ownUid: ME.uid + 1,
  });
  pairings.push(pairing);
  const home = startPlacedHome({
    userData,
    port,
    pairing: () => pairing,
    now: Date.now,
    binding: { backend: "claude", accountId: "claude" },
    profiles: { pi: PI_CONTROL_PROFILE, claude: CLAUDE_CONTROL_PROFILE },
  });
  homes.push(home);
  await home.listen();
  const { repo } = await home.repos.setup({ kind: "adopt", path: website });
  home.repos.configure(repo.id, { runsIn: RUNTIME });
  const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
  await home.settled();
  expect(await work(["join", link], env, "yes\n").exited).toBe(0);
  const deviceId = pairing.list()[0]?.id ?? "";
  const running = work(["run"], env);
  await expect
    .poll(running.lines, { timeout: RUN_START_TIMEOUT_MS })
    .toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
  await expect.poll(() => home.placed.ready(deviceId, "none")).toBe(true);
  const copyOf = (taskId: string) => join(me.dataDir, "worktrees", taskId);
  const start = async (taskId: string) => {
    seedTask(home.tasks, {
      id: taskId,
      title: "website",
      prompt: "Write the page.",
      status: "queued",
      repoId: repo.id,
      deviceId,
    });
    await home.supervisor.starts.dispatchQueuedTask(taskId);
  };

  const bystander = `infinitary-placed-bystander-${process.pid}`;
  const removeBystander = startBystander(bystander);
  try {
    const before = containers();
    await start(TASK);
    await expect
      .poll(() => { const task = home.tasks.get(TASK); return couldNotStartOf(task) ?? task?.outcome; }, { timeout: 4 * 60_000 })
      .toBe(PLACED_REPORT);
    const words = answered.map((one, index) => `answer ${index + 1}:\n${one}`).join("\n\n");
    mkdirSync(process.env.PROOF_OUT as string, { recursive: true });
    writeFileSync(join(process.env.PROOF_OUT as string, `${RUNTIME}-claude-stopped.txt`), words);
    console.log(words);
    expect(before).toContain(bystander);
    const after = answered[2] ?? "";
    expect(Number(reading(after, "first"))).toBeGreaterThan(5);
    expect(reading(after, "second")).toBe(reading(after, "first"));
  } finally {
    removeBystander();
  }
});
