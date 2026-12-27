// Throwaway, never merged: pictures and measurements of Find at each length.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { manyListings } from "../helpers/manyListings";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { standInIndex } from "./listedItems";
import { heroShot, windowShot } from "./pictures";
import { setThemeViaSettings } from "./theme";
import { pressKey, runFromSearch } from "./windowKeys";

/** Waits for the closed command menu's fade: its dialog leaves the tree before the fade ends. */
const still = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        const moving = () =>
          document.getAnimations().filter((one) => {
            const end = one.effect?.getComputedTiming().endTime;
            return one.playState === "running" && end !== Number.POSITIVE_INFINITY;
          }).length;
        for (let quiet = 0; quiet < 20; quiet++) {
          if (moving()) return false;
          await new Promise((done) => requestAnimationFrame(done));
        }
        return true;
      }),
    )
    .toBe(true);

for (const count of [0, 17, 3000, 20000]) {
  test(`after ${count}`, async () => {
    test.setTimeout(300_000);
    const OUT = test.info().outputPath("evidence");
    mkdirSync(OUT, { recursive: true });
    const listings = manyListings(count);
    const index = await standInIndex(listings);
    const at = await launchApp({ withMockProvider: true, env: { INFINITARY_LISTINGS_URL: index.url } });
    const { app, page } = at;
    const field = page.locator("[data-community-find]");
    const idle = page.locator("[data-community-lists]");
    const last = page.locator(".fm-shared-list > section > button").last();
    const open = async () => {
      await runFromSearch(app, page, "settings.community");
      await expect(field).toBeFocused();
      await expect(idle).toHaveAttribute("aria-busy", "false");
      await still(page);
    };
    try {
      await resizeWindow(app, page, { width: 1440, height: 900 });
      for (const theme of ["dark", "light"] as const) {
        const shot = async (name: string) => {
          await still(page);
          await windowShot(page, join(OUT, `${count}-${name}-${theme}.png`));
        };
        await setThemeViaSettings(page, theme);
        await open();
        await shot("open");
        if (count) {
          await field.fill("clock");
          await expect(page.locator(".fm-shared-list").first()).not.toContainText("Newest");
          await shot("clock");
          await field.fill("zebra");
          await expect(page.locator("[data-community-none]")).toBeVisible();
          await shot("none");
          await field.fill("");
          await expect(page.locator(".fm-shared-list").first()).toContainText("Newest");
        }
        if (count >= 17) {
          const all = page.getByRole("button", { name: /^Show all .* runbooks$/ });
          await pressKey(all, "Enter");
          await expect(page.locator('input[value="runbook"]')).toBeFocused();
          await shot("kind");
          if (count > 100) {
            await last.scrollIntoViewIfNeeded();
            await shot("kind-end");
            await pressKey(last, "Enter");
            await expect(page.locator("[data-shared-item]")).toHaveCount(40);
            await shot("continued");
            await field.fill("clock");
            await expect(page.locator(".fm-shared-list")).toContainText("best match first");
            await shot("kind-clock");
          }
          await field.fill("");
          await page.locator("[data-community-lists] label").first().click();
        }
        if (count === 3000) {
          await resizeWindow(app, page, { width: 960, height: 800 });
          await field.scrollIntoViewIfNeeded();
          await shot("narrow");
          await resizeWindow(app, page, { width: 1440, height: 900 });
        }
        await page.keyboard.press("Escape");
      }
      await open();
      const measured = await page.evaluate(async () => {
        const size = (one: unknown) => new TextEncoder().encode(JSON.stringify(one)).length;
        const median = (all: number[]) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
        const { find } = window.infinitary.listings;
        const words = "weekly clock";
        const keys: number[] = [];
        let largest = 0;
        for (let round = 0; round < 10; round++)
          for (let to = 1; to <= words.length; to++) {
            const t = performance.now();
            const answer = await find({ words: words.slice(0, to), each: true });
            keys.push(performance.now() - t);
            largest = Math.max(largest, size(answer));
          }
        const opening = await find({ words: "", each: true });
        const page1 = await find({ words: "", kind: "runbook" });
        // A key pressed until its rows are drawn: the heading always changes with the first and the last.
        const field = document.querySelector<HTMLInputElement>("[data-community-find]");
        const root = document.querySelector("[data-community-lists]");
        const drawn: number[] = [];
        if (field && root && opening.rows.length > 0) {
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
          for (let round = 0; round < 20; round++) {
            const head = () => root.querySelector("section > :first-child")?.textContent;
            const was = head();
            const t = performance.now();
            set?.call(field, round % 2 ? "" : "clock");
            field.dispatchEvent(new Event("input", { bubbles: true }));
            while (head() === was && performance.now() - t < 5000)
              await new Promise((done) => requestAnimationFrame(done));
            drawn.push(performance.now() - t);
          }
        }
        return {
          keyMedianMs: median(keys), keyMaxMs: Math.max(...keys), drawnMedianMs: median(drawn),
          openingBytes: size(opening), pageBytes: size(page1), largestKeyBytes: largest,
        };
      });
      appendFileSync(join(OUT, "sizes.jsonl"), `${JSON.stringify({
        count, ...measured, indexBytes: JSON.stringify({ version: 1, listings }).length,
        asked: index.requests.length,
        namingTheirVersion: index.requests.filter((one) => one.headers["if-none-match"]).length,
      })}\n`);
      if (count === 3000)
        await heroShot(app, page, {
          region: page.locator('[data-community-panel="find"]'),
          name: "community-find-thousands", dir: OUT,
          ready: open,
        });
    } finally {
      await at.close();
      await index.close();
    }
  });
}
