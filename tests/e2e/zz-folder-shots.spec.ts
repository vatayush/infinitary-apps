import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { projectPanelItemId } from "../../src/shared/projectPanels";
import { scratchDir } from "../helpers/scratchDirs";
import { execFileSync } from "node:child_process";
import { panelAddedLine } from "../../src/core/personal/panelLines";
import { cardBody, observeBody, panelBody } from "./frames";
import { feedLine } from "./rails";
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

const STATE = "after" as "before" | "after";
const out = () => test.info().outputPath("evidence");
const to = (name: string) => join(out(), `${name}-${STATE}.png`);

function note(scenario: string, words: string) {
  const line = `PROOF ${process.platform} [${scenario}] ${words}`;
  console.log(line);
  appendFileSync(join(out(), "proof.txt"), `${line}\n`);
}
const flat = async (at: import("@playwright/test").Locator) => (await at.innerText()).replace(/\s+/g, " ").trim();
const added = (page: Page) => page.getByRole("button", { name: "Add it", exact: true });

async function observed(page: Page, id: string) {
  const badges = observeBody(page).locator(`[data-observe-mount="${id}"] .row-badges`);
  await expect(badges).toBeAttached({ timeout: 30_000 });
  return (await badges.textContent())?.replace(/\s+/g, " ").trim();
}
async function openObserve(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Observe" }).click();
}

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
  let at = await launchApp({ scenarios: [installPanel, personalPanels], withMockProvider: true, userDataDir, deviceScaleFactor: 2 });
  let { app, page } = at;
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
    const from = cardBody(page, "Add the Tokyo panel?").locator("dl").first().locator("dd").first();
    await expect(from).toContainText(folder);
    note("nameless-folder-add", `add card title "Add the Tokyo panel?"; From row: "${(await flat(from)).replace(folder, "<the whole folder>")}"`);
    await done("Add it");
    const panel = page.locator('[data-side-panel="my-clock"]');
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Add it", exact: true })).toHaveCount(0);
    await expect(feedLine(page, panelAddedLine("Tokyo", null))).toBeVisible();
    note("readers-agree", `feed line for the nameless one: "${await flat(feedLine(page, panelAddedLine("Tokyo", null)))}"`);
    const mine = page.locator('[data-side-panel="clock-0"] header').first();
    const theirs = panel.locator("header").first();
    expect((await theirs.ariaSnapshot()).replaceAll("Tokyo", "Berlin")).toBe(await mine.ariaSnapshot());
    note("nameless-folder-add", `header "${await flat(theirs)}" beside the workspace panel's "${await flat(mine)}"; the two read the same apart from the title`);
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
    const own = rowMenu(page.locator('[data-panels-settings] [data-panels-row="clock-0"]'), "Berlin");
    await own.button.click();
    await expect(own.item("share")).toBeVisible();
    note("share-by-source", `workspace panel's menu: ${(await own.menu.locator("[data-menu-item]").allInnerTexts()).join(" | ").replace(/\s+/g, " ")}`);
    await atRest(own.item("share"));
    await windowShot(page, to("settings-workspace"));
    await page.keyboard.press("Escape");
    const group = page.locator("[data-panels-added]");
    const addedFrom = settingRow(page, "added-panel-my-clock").locator("[data-added-from]");
    if (STATE === "after") await expect(addedFrom).toHaveText(folder);
    note("readers-agree", `Settings' Added row for it: "${(await flat(addedFrom)).replace(folder, "<the whole folder>")}"`);
    await group.scrollIntoViewIfNeeded();
    await atRest(group);
    await regionShot(group, to("settings-added"));
    const menu = rowMenu(row, "Tokyo");
    await menu.button.click();
    await expect(menu.item("remove")).toBeVisible();
    await expect(menu.item("share")).toHaveCount(0);
    note("share-by-source", `nameless folder panel's menu: ${(await menu.menu.locator("[data-menu-item]").allInnerTexts()).join(" | ").replace(/\s+/g, " ")}`);
    await atRest(menu.item("remove"));
    await windowShot(page, to("settings"));
    await menu.item("remove").click();
    await regionShot(row, to("remove"));
    note("nameless-folder-add", `remove question: "${await flat(row.locator("[data-remove-words]"))}"`);
    await row.getByRole("button", { name: m.panelRemoveCancel() }).click();
    await page.keyboard.press("Escape");

    await openObserve(page);
    note("readers-agree", `Observe for the nameless one: "${await observed(page, "my-clock")}"; for the workspace one: "${await observed(page, "clock-0")}"`);
    await page.keyboard.press("Escape");

    if (STATE === "after") {
      writeFileSync(file, JSON.stringify(named));
      await waitForFirstmateIdle(page);
      await say(page, `${ADD_PANEL_PROMPT_MARKER}${folder}`);
      await expect(panel.locator("[data-side-panel-attribution]")).toHaveText("Ana Ruiz", { timeout: 60_000 });
      await regionShot(panel.locator("header").first(), to("header-named"));
      note("named-folder-maker", `after its folder names a maker the header reads "${await flat(panel.locator("header").first())}"`);
      await openObserve(page);
      note("readers-agree", `Observe for the named one: "${await observed(page, "my-clock")}"`);
      await page.keyboard.press("Escape");
      await runFromSearch(app, page, "settings.panels");
      await menu.pick("remove");
      note("readers-agree", `Settings' Added row for the named one: "${(await flat(addedFrom)).replace(folder, "<the whole folder>")}"`);
      await group.scrollIntoViewIfNeeded();
      await atRest(group);
      await regionShot(group, to("settings-added-named"));
      note("named-folder-maker", `remove question: "${await flat(row.locator("[data-remove-words]"))}"`);
      await row.getByRole("button", { name: m.panelRemoveCancel() }).click();
      await page.keyboard.press("Escape");
      writeFileSync(file, JSON.stringify(base));
      await waitForFirstmateIdle(page);
      await say(page, `${ADD_PANEL_PROMPT_MARKER}${folder}`);
      await expect(page.getByRole("button", { name: "Update it", exact: true })).toBeVisible({ timeout: 60_000 });
      await waitForFirstmateIdle(page);
      await windowShot(page, to("drops-maker"));
      const opening = await cardBody(page, "Update the Tokyo panel?").locator("body").innerText();
      note("maker-dropped-asks", `the first ask's card says: "${opening.replace(folder, "<the whole folder>").replace(/\s+/g, " ").slice(0, 400)}"`);
      await done("Keep the old one");
      await expect(page.getByRole("button", { name: "Update it", exact: true })).toHaveCount(0);
      await waitForFirstmateIdle(page);
      await expect(panel.locator("[data-side-panel-attribution]")).toHaveText("Ana Ruiz");
      note("maker-dropped-asks", `after Keep the old one the header still reads "${await flat(panel.locator("header").first())}"`);
      await say(page, `${ADD_PANEL_PROMPT_MARKER}${folder}`);
      await expect(page.getByRole("button", { name: "Update it", exact: true })).toBeVisible({ timeout: 60_000 });
      await expect(panel.locator("[data-side-panel-attribution]")).toHaveText("Ana Ruiz");
      note("maker-dropped-asks", "adding the folder again asked on a card again, and the maker stayed until the click");
      await waitForFirstmateIdle(page);
      await done("Update it");
      await expect(panel.locator("[data-side-panel-attribution]")).toHaveCount(0);
      note("maker-dropped-asks", `after Update it the header reads "${await flat(panel.locator("header").first())}"`);
      // A second folder that names its maker from the start: its own first card and feed line.
      const second = join(root, "named-clock");
      cpSync(folder, second, { recursive: true });
      writeFileSync(join(second, "manifest.json"), JSON.stringify({ ...named, title: "Lima" }));
      await waitForFirstmateIdle(page);
      await say(page, `${ADD_PANEL_PROMPT_MARKER}${second}`);
      await expect(added(page)).toBeVisible({ timeout: 60_000 });
      const titled = page.getByRole("region", { name: "Add the Lima panel by Ana Ruiz?", exact: true });
      await expect(titled.first()).toBeVisible();
      await waitForFirstmateIdle(page);
      await windowShot(page, to("add-card-named"));
      await done("Add it");
      const lima = feedLine(page, panelAddedLine("Lima", "Ana Ruiz"));
      await expect(lima).toBeVisible({ timeout: 60_000 });
      note("named-folder-maker", `card "Add the Lima panel by Ana Ruiz?"; feed line "${await flat(lima)}"`);
      await waitForFirstmateIdle(page);
      await at.close();
      at = await launchApp({ withMockProvider: true, userDataDir, deviceScaleFactor: 2 });
      ({ app, page } = at);
      await resizeWindow(app, page, { width: 1440, height: 900 });
      const again = page.locator('[data-side-panel="my-clock"]');
      await expect(again).toBeVisible({ timeout: 60_000 });
      await expect(again.locator("[data-side-panel-attribution]")).toHaveCount(0);
      const inside = panelBody(page, "my-clock").locator("body");
      await expect(inside).toContainText(/\d{1,2}:\d{2}/, { timeout: 60_000 });
      note("nameless-folder-add", `after a restart the header reads "${await flat(again.locator("header").first())}" and its frame draws "${await flat(inside)}"`);
      note("named-folder-maker", `after a restart the named one's header reads "${await flat(page.locator('[data-side-panel="named-clock"] header').first())}"`);
      await windowShot(page, to("restarted"));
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
    await expect(page.getByRole("region", { name: "Add the Deploys panel from harbour?", exact: true }).first()).toBeVisible();
    note("project-panel-from", 'card "Add the Deploys panel from harbour?"');
    await expect(page.getByRole("tab", { name: "Observe" })).toHaveCount(0);
    await expect(cardBody(page, "Add the Deploys panel from harbour?").locator("dl").first()).toContainText("Your tasks");
    await regionShot(page.getByRole("region", { name: "Add the Deploys panel from harbour?", exact: true }).first(), to("project-card"));
    await done("Add it");
    await expect(page.getByRole("button", { name: "Add it", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const line = feedLine(page, panelAddedLine("Deploys", { project: "harbour" }));
    await expect(line).toBeVisible({ timeout: 60_000 });
    const header = page.locator("[data-side-panel]", { hasText: "Deploys" }).locator("header").first();
    note("project-panel-from", `feed line "${await flat(line)}"; header "${await flat(header)}"`);
    await expect(header.locator("[data-side-panel-attribution]")).toHaveText("harbour");
    await windowShot(page, to("project-feed"));
  } finally {
    await at.close();
  }
});
