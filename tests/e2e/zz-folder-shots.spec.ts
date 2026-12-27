import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { projectPanelItemId } from "../../src/shared/projectPanels";
import { scratchDir } from "../helpers/scratchDirs";
import { execFileSync } from "node:child_process";
import { waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { atRest, resizeWindow } from "./layout";
import { rowMenu } from "./panelRowMenu";
import { seedClockPanels } from "./personalFixtures";
import { heroShot, regionShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import { ADD_PANEL_PROMPT_MARKER, installPanel } from "./scenarios/installPanel";
import { personalPanels } from "./scenarios/personalPanels";
import { settingRow } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

const STATE = "before" as "before" | "after";
const out = () => test.info().outputPath("evidence");
const to = (name: string) => join(out(), `${name}-${STATE}.png`);

async function say(page: Page, words: string) {
  const input = promptInput(page);
  await input.click();
  await input.fill(words);
  await input.press("Enter");
}

test("folder panel pictures", async () => {
  test.setTimeout(600_000);
  mkdirSync(out(), { recursive: true });
  const userDataDir = scratchDir("infinitary-shots-");
  seedClockPanels(userDataDir, [{ title: "Berlin", zone: "Europe/Berlin" }]);
  const root = scratchDir("infinitary-shots-panels-");
  const folder = join(root, "my-clock");
  cpSync("tests/fixtures/personal-skills/tokyo-clock", folder, { recursive: true });
  const file = join(folder, "manifest.json");
  const base = { ...JSON.parse(readFileSync(file, "utf8")), placement: { x: "left", y: "top" }, order: 5, reads: ["tasks.board"] };
  // Before, a folder add with no maker is refused, so the reporter had to write one.
  const named = { ...base, name: "Ana Ruiz", version: "1.0.0" };
  writeFileSync(file, JSON.stringify(STATE === "before" ? named : base));
  const at = await launchApp({ scenarios: [installPanel, personalPanels], withMockProvider: true, userDataDir, deviceScaleFactor: 2 });
  const { app, page } = at;
  const done = async (label: string) => {
    await page.getByRole("button", { name: label, exact: true }).click();
  };
  try {
    await resizeWindow(app, page, { width: 1440, height: 900 });
    await waitForFirstmateIdle(page);
    await say(page, `${ADD_PANEL_PROMPT_MARKER}${folder}`);
    await expect(page.getByRole("button", { name: "Add it", exact: true })).toBeVisible({ timeout: 60_000 });
    await waitForFirstmateIdle(page);
    await windowShot(page, to("add-card"));
    await done("Add it");
    const panel = page.locator('[data-side-panel="my-clock"]');
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Add it", exact: true })).toHaveCount(0);
    await expect(page.frameLocator('[data-side-panel="my-clock"] iframe').locator("body")).toContainText(/\d{1,2}:\d{2}/, { timeout: 60_000 });
    await windowShot(page, to("window"));
    await regionShot(panel.locator("header").first(), to("header"));
    if (STATE === "after")
      await heroShot(app, page, {
        region: panel,
        anchors: [page.locator('[data-side-panel="clock-0"]')],
        name: "own-folder-panel-titles",
        dir: out(),
      });
    await runFromSearch(app, page, "settings.panels");
    const row = page.locator('[data-panels-settings] [data-panels-row="my-clock"]');
    await expect(row).toBeVisible();
    const group = page.locator("[data-panels-added]");
    const addedFrom = settingRow(page, "added-panel-my-clock").locator("[data-added-from]");
    await expect(addedFrom).toBeVisible();
    await group.scrollIntoViewIfNeeded();
    await atRest(group);
    await regionShot(group, to("settings-added"));
    const menu = rowMenu(row, "Tokyo");
    await menu.button.click();
    await expect(menu.item("remove")).toBeVisible();
    await atRest(menu.item("remove"));
    await windowShot(page, to("settings"));
    await menu.item("remove").click();
    await regionShot(row, to("remove"));
    await row.getByRole("button", { name: m.panelRemoveCancel() }).click();
    await page.keyboard.press("Escape");

    if (STATE === "after") {
      writeFileSync(file, JSON.stringify(named));
      await waitForFirstmateIdle(page);
      await say(page, `${ADD_PANEL_PROMPT_MARKER}${folder}`);
      await expect(panel.locator("[data-side-panel-attribution]")).toHaveText("Ana Ruiz", { timeout: 60_000 });
      await regionShot(panel.locator("header").first(), to("header-named"));
      writeFileSync(file, JSON.stringify(base));
      await waitForFirstmateIdle(page);
      await say(page, `${ADD_PANEL_PROMPT_MARKER}${folder}`);
      await expect(page.getByRole("button", { name: "Update it", exact: true })).toBeVisible({ timeout: 60_000 });
      await waitForFirstmateIdle(page);
      await windowShot(page, to("drops-maker"));
      await done("Update it");
      await expect(panel.locator("[data-side-panel-attribution]")).toHaveCount(0);
    }

    const repoDir = scratchDir("infinitary-shots-harbour-");
    const at2 = join(repoDir, ".infinitary/panels/deploys");
    mkdirSync(at2, { recursive: true });
    writeFileSync(join(at2, "manifest.json"), JSON.stringify({ title: "Deploys", placement: { x: "left", y: "top" }, reads: ["tasks.board"] }));
    writeFileSync(join(at2, "panel.tsx"), "export default function Panel() {\n  return <p>3 deploys today</p>;\n}\n");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repoDir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "Start");
    const { repo } = await page.evaluate(
      (path) => window.infinitary.repos.setup({ kind: "adopt", path, name: "harbour" }),
      repoDir,
    );
    const id = projectPanelItemId(repo.id, "deploys");
    await expect
      .poll(() => page.evaluate(async (id) => (await window.infinitary.settings.getProjectPanels()).some((one) => one.id === id), id), { timeout: 90_000 })
      .toBe(true);
    await runFromSearch(app, page, "settings.panels");
    await pressKey(settingRow(page, `project-panel-${id}`).getByRole("switch", { name: "Deploys" }), "Space");
    await expect(page.getByRole("button", { name: "Add it", exact: true })).toBeVisible({ timeout: 30_000 });
    await windowShot(page, to("project-card"));
    await done("Add it");
    await expect(page.getByRole("button", { name: "Add it", exact: true })).toHaveCount(0);
    await windowShot(page, to("project-feed"));
  } finally {
    await at.close();
  }
});
