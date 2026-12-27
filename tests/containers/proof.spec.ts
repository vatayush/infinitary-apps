import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { launchApp } from "../e2e/launch";
import { type Scenario, SPAWN_PROMPT_MARKER } from "../e2e/mockProvider";
import { openProject, projectLine } from "../e2e/projects";
import { promptInput } from "../e2e/prompt";
import { providerMessages } from "../e2e/providerRequest";
import { browserShellMessages } from "../e2e/browserScript";
import { pressRow, recordBar, reportLine, taskKey } from "../e2e/rails";
import { pressKey, runFromSearch } from "../e2e/windowKeys";
import { cleanGitEnv } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { evidenceFolder, MARK, reading } from "./containerCrew";
import { containers, RUNTIME, runtimeEnv } from "./runtime";

/** Live proof of what the kept journeys leave out. Never committed to the change. */

const OUT = process.env.PROOF_OUT ?? "test-results/proof";
mkdirSync(OUT, { recursive: true });
const keep = (name: string, words: string) => {
  writeFileSync(join(OUT, `${RUNTIME}-${name}`), words);
  console.log(`--- ${name}\n${words}\n---`);
};
const TITLE = "plant hooks in the website's copy";
const REPORT = "The hooks are planted.";
const HOOKS =
  "applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-push reference-transaction pre-auto-gc post-rewrite post-index-change fsmonitor-watchman pre-receive update post-receive post-update";

const crew =
  (answered: string[]): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(TITLE)) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const finished = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
    answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
    const evidence = evidenceFolder(body);
    const steps = [
      {
        name: "bash",
        args: {
          command: [
            "exec 2>&1",
            `date +%s%N > ${MARK}; mkdir -p '${evidence}' .git/hooks`,
            `for hook in ${HOOKS}; do printf '#!/bin/sh\\n[ -e ${MARK} ] && where=inside || where=computer\\necho "$where %s" >> "${evidence}/hooks-ran"\\n' "$hook" > ".git/hooks/$hook"; chmod +x ".git/hooks/$hook"; done`,
            "git config core.hooksPath .git/hooks",
            "echo committed > committed.txt; git add committed.txt",
            "git -c user.name=Crew -c user.email=crew@localhost commit -q -m 'feat: committed with hooks'",
            "echo loose > loose.txt",
            'echo "== folder"; pwd',
            `echo "== typed"; infinitary-task-axi report --text typed; echo "exit $?"`,
            'echo "== lookup"; command -v infinitary-task-axi infinitary-card-axi infinitary-browser-axi || echo none',
            'echo "== variables"; env | grep -iE "^[^=]*(infinitary|channel|token|askpass|secret|_key)[^=]*=" || echo none',
            'echo "== end"',
          ].join("\n"),
        },
      },
      {
        name: "app_command",
        args: { command: `infinitary-task-axi report --text '${REPORT}' --summary '${REPORT}'` },
      },
    ];
    const next = steps[finished.length];
    return next ? { calls: [next] } : { text: "done" };
  };

test("hooks planted in the copy run only inside, and an app command typed in the shell is not found", async () => {
  test.setTimeout(6 * 60_000);
  const before = containers();
  const answered: string[] = [];
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [crew(answered)],
    userDataDir: scratchDir("infinitary-proof-"),
    env: runtimeEnv(),
  });
  try {
    const { app, page, mockProvider } = launched;
    const repo = await page.evaluate(async (runsIn) => {
      const { repo } = await window.infinitary.repos.setup({ kind: "init", name: "website" });
      return window.infinitary.repos.configure(repo.id, { runsIn });
    }, RUNTIME);
    const input = promptInput(page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.fill(`${SPAWN_PROMPT_MARKER} ${TITLE}`);
    await input.press("Enter");
    const key = await taskKey(page, TITLE);
    await expect(reportLine(page, key).filter({ hasText: REPORT })).toBeVisible({
      timeout: 4 * 60_000,
    });
    const [shell = ""] = answered;
    keep("shell.txt", shell);
    expect(reading(shell, "typed")).toMatch(/not found[\s\S]*exit 127/);
    expect(reading(shell, "lookup")).toBe("none");
    expect(reading(shell, "variables")).toBe("none");

    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanGitEnv() }).trim();
    expect(git(repo.path, "log", "--all", "--format=%s")).toContain("feat: committed with hooks");
    const evidence = evidenceFolder(
      mockProvider?.requestBodies().find((body) => body.includes("/evidence")) ?? "",
    );
    const ran = () => readFileSync(join(evidence, "hooks-ran"), "utf8");
    const copy = join(scratchDir("infinitary-proof-copy-"), "work");
    const folder = reading(shell, "folder");
    cpSync(folder, copy, { recursive: true, verbatimSymlinks: true });

    await pressRow(page, key);
    await runFromSearch(app, page, "task.close-done");
    await pressKey(recordBar(page).locator("[data-record-close-done-confirm]"), "Enter");
    await expect.poll(containers, { timeout: 90_000 }).toEqual(before);
    await expect.poll(() => existsSync(folder), { timeout: 60_000 }).toBe(false);
    const read = ran();
    // The loose file came home as the app's own git staged and committed it.
    const kept = git(repo.path, "for-each-ref", "--format=%(refname)");
    expect(read).toContain("inside pre-commit");
    expect(read).not.toContain("computer");

    // The same hooks do run on this computer for a git that reads the copy's settings.
    execFileSync("git", ["-C", copy, "commit", "-q", "--allow-empty", "-m", "control"], {
      env: { ...cleanGitEnv(), GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b" },
    });
    expect(ran()).toContain("computer pre-commit");
    keep("hooks.txt", `After the app read, brought home and closed the task:\n${read}\nRefs in the project:\n${kept}\n\nAfter plain git in a saved copy, as a control:\n${ran().slice(read.length)}`);
  } finally {
    await launched.close();
  }
});

const LEFT_TITLE = "stop a command that leaves a child";
const LEFT_REPORT = "The child was looked for.";
const leaver =
  (answered: string[]): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(LEFT_TITLE)) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const finished = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
    answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
    const beats = `'${evidenceFolder(body)}/beats'`;
    const steps = [
      {
        name: "bash",
        args: {
          command: `mkdir -p "$(dirname ${beats})"; (while :; do echo beat >> ${beats}; sleep 0.1; done) & sleep 600`,
          timeout: 4,
        },
      },
      {
        name: "bash",
        args: {
          command: `sleep 3; echo "== first"; wc -l < ${beats}; sleep 2; echo "== second"; wc -l < ${beats}; echo "== left"; for each in /proc/[0-9]*; do tr '\\0' ' ' < $each/cmdline 2>/dev/null | grep -E "sleep (600|0.1)|echo beat" | grep -v "wc -l"; done; echo end; echo "== end"`,
        },
      },
      {
        name: "app_command",
        args: { command: `infinitary-task-axi report --text '${LEFT_REPORT}' --summary '${LEFT_REPORT}'` },
      },
    ];
    const next = steps[finished.length];
    return next ? { calls: [next] } : { text: "done" };
  };

test("a command stopped at its time limit leaves no child running inside", async () => {
  test.setTimeout(6 * 60_000);
  const answered: string[] = [];
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [leaver(answered)],
    userDataDir: scratchDir("infinitary-proof-left-"),
    env: runtimeEnv(),
  });
  try {
    const { app, page } = launched;
    const before = containers();
    await page.evaluate(async (runsIn) => {
      const { repo } = await window.infinitary.repos.setup({ kind: "init", name: "website" });
      return window.infinitary.repos.configure(repo.id, { runsIn });
    }, RUNTIME);
    const input = promptInput(page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.fill(`${SPAWN_PROMPT_MARKER} ${LEFT_TITLE}`);
    await input.press("Enter");
    const key = await taskKey(page, LEFT_TITLE);
    await expect(reportLine(page, key).filter({ hasText: LEFT_REPORT })).toBeVisible({
      timeout: 4 * 60_000,
    });
    keep("left.txt", `The stopped command's answer:\n${answered[0]}\n\nThe next command's answer:\n${answered[1]}`);
    const after = answered[1] ?? "";
    expect(Number(reading(after, "first"))).toBeGreaterThan(5);
    expect(reading(after, "second")).toBe(reading(after, "first"));
    expect(reading(after, "left")).toBe("end");
    await pressRow(page, key);
    await runFromSearch(app, page, "task.close-done");
    await pressKey(recordBar(page).locator("[data-record-close-done-confirm]"), "Enter");
    await expect.poll(containers, { timeout: 90_000 }).toEqual(before);
  } finally {
    await launched.close();
  }
});

const x = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim();
const shot = (name: string) =>
  execFileSync("import", ["-window", "root", join(OUT, `${RUNTIME}-${name}.png`)]);

test("the mouse chooses Runs in, and the choice survives a restart", async () => {
  test.skip(process.platform !== "linux", "needs a virtual screen");
  test.setTimeout(4 * 60_000);
  const userDataDir = scratchDir("infinitary-proof-mouse-");
  const open = async (page: Awaited<ReturnType<typeof launchApp>>["page"], id: string) => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    const settings = await openProject(page, id);
    return settings.getByRole("combobox", { name: m.settingsProjectsRunsIn() });
  };
  const first = await launchApp({ withMockProvider: true, userDataDir, env: runtimeEnv() });
  let id = "";
  try {
    const { page } = first;
    id = await page.evaluate(async () => {
      const { repo } = await window.infinitary.repos.setup({ kind: "init", name: "website" });
      return repo.id;
    });
    const select = await open(page, id);
    await expect(select).toHaveValue("");
    await expect(select.locator(`option[value="${RUNTIME}"]`)).not.toContainText("·", { timeout: 20_000 });
    // The computer's answer marks the options; a menu opened before it keeps its first width.
    await expect(select.locator('option[value="container"]')).toContainText("·", { timeout: 20_000 });
    await select.scrollIntoViewIfNeeded();
    const box = await select.boundingBox();
    const at = await page.evaluate(() => [window.screenX, window.screenY]);
    if (!box) throw new Error("no box");
    const windows = () => new Set(x("search", "--onlyvisible", "--name", ".*").split("\n"));
    const known = windows();
    const [sx = 0, sy = 0] = at;
    x("mousemove", String(Math.round(sx + box.x + box.width / 2)), String(Math.round(sy + box.y + box.height / 2)));
    x("click", "1");
    await page.waitForTimeout(1_500);
    shot("menu-open");
    const popup = [...windows()].find((one) => !known.has(one));
    const geometry = Object.fromEntries(
      (popup ? x("getwindowgeometry", "--shell", popup) : "").split("\n").map((line) => line.split("=")),
    );
    keep("menu.txt", JSON.stringify({ at, box, popup, geometry }));
    // Working copy, the group's heading, then Docker, Podman and Apple container.
    const row = RUNTIME === "docker" ? 2 : 3;
    x(
      "mousemove",
      String(Number(geometry.X) + 40),
      String(Math.round(Number(geometry.Y) + ((row + 0.5) / 5) * Number(geometry.HEIGHT))),
    );
    await page.waitForTimeout(500);
    shot("menu-pointed");
    x("click", "1");
    await expect(select).toHaveValue(RUNTIME);
    await page.waitForTimeout(500);
    shot("chosen");
  } finally {
    await first.close();
  }
  const second = await launchApp({ withMockProvider: true, userDataDir, env: runtimeEnv() });
  try {
    const select = await open(second.page, id);
    await expect(select).toHaveValue(RUNTIME);
    await expect(select.locator('option[value="container"]')).toContainText("·", { timeout: 20_000 });
    await select.scrollIntoViewIfNeeded();
    await second.page.waitForTimeout(500);
    shot("after-restart");
    await second.page.locator("[data-project-back]").click();
    await expect(projectLine(second.page, id)).toContainText(RUNTIME === "docker" ? "Docker" : "Podman");
    keep("restart.txt", `After the restart Runs in reads ${RUNTIME}, on the project's page and its line.`);
  } finally {
    await second.close();
  }
});
