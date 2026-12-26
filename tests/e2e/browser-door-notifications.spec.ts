import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { startedPushService } from "../helpers/browserPushService";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import {
  pressNotification,
  shownNotifications,
  standInBrowserPush,
  workerPushes,
} from "./browserNotifications";
import { openDevices } from "./deviceFixtures";
import { launchApp } from "./launch";
import { pairTab } from "./pairedBrowser";
import { promptInput } from "./prompt";
import { PUSHED_CARD_LINE, pushedCardPrompt, pushedCards } from "./scenarios/pushedCards";
import { expectUpdateSeen, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * Card notifications in a paired browser (docs/browser-door.md,
 * "Notifications"), from the approved plan for them: a browser that turned
 * them on gets each new card while its page is closed, sealed to it at its own
 * push service and by nobody else's way; nothing goes while someone is at the
 * page; a press opens the card; Settings -> Devices says when one last showed;
 * and Remove ends them. Settings is driven by keys (docs/keyboard.md).
 */

const SEEN_HERE = "Berth plan";
const FIRST_AWAY = "Harbour choice";
const SECOND_AWAY = "Tide table";
const AFTER_REMOVE = "Crane hours";

async function ask(page: Page, title: string): Promise<void> {
  const prompt = promptInput(page);
  await prompt.fill(pushedCardPrompt(title));
  await pressKey(prompt, "Enter");
}

test("a paired browser is notified of a card while its page is closed, opens it on a press, and hears no more once removed", async () => {
  const userDataDir = scratchDir("infinitary-browser-notifications-");
  const service = await startedPushService();
  const port = await claimedPort();
  const origin = `http://localhost:${port}`;
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [pushedCards()],
    env: {
      INFINITARY_BROWSER_DOOR_PORT: String(port),
      INFINITARY_BROWSER_PUSH_SERVICE: service.origin,
    },
  });
  let browser: Browser | undefined;
  try {
    const { page } = launched;
    browser = await chromium.launch();
    const context = await browser.newContext();
    const stood = service.browser();
    await standInBrowserPush(context, origin, stood.subscription);
    const beside = await context.newPage();
    const pushes = await workerPushes(beside, origin);

    const tab = await context.newPage();
    await pairTab(page, tab);
    const row = page.locator("[data-browser-row]");
    await expect(row).toContainText(m.devicesBrowserNotifyOff());

    // Turned on in the browser itself, by keys: the browser asks its person, and both windows say so.
    await openDevices(tab);
    const turnOn = tab.getByRole("button", { name: m.devicesBrowserNotifyTurnOn() });
    await expect(tab.locator("[data-browser-home-screen]")).toHaveText(
      m.devicesBrowserNotifyHomeScreen(),
    );
    await pressKey(turnOn, "Enter");
    await expect(turnOn).toHaveCount(0);
    await expect(row).toContainText(m.devicesBrowserNotifyOn());
    await expect(tab.locator("[data-browser-row]")).toContainText(m.devicesBrowserNotifyOn());

    // While someone is at the page the card is read there, and nothing is posted.
    await tab.keyboard.press("Escape");
    await ask(page, SEEN_HERE);
    await expect(shownCard(tab, SEEN_HERE)).toBeVisible({ timeout: 30_000 });
    const seen = await tab.evaluate(async () => (await window.infinitary.cards.list())[0]?.id);
    await expectUpdateSeen(tab, seen ?? "");
    await tab.close();
    await expect(row).not.toContainText(m.devicesBrowserConnected());

    // With the page closed, each new card is posted sealed, and only this browser's keys read it.
    await ask(page, FIRST_AWAY);
    await expect.poll(() => service.posts.length, { timeout: 30_000 }).toBe(1);
    await ask(page, SECOND_AWAY);
    await expect.poll(() => service.posts.length, { timeout: 30_000 }).toBe(2);
    expect(service.refusals).toEqual([]);
    const cards = service.posts.map((post) => stood.opened(post.body));
    expect(cards.map(({ kind, title, body }) => ({ kind, title, body }))).toEqual(
      [FIRST_AWAY, SECOND_AWAY].map((title) => ({
        kind: "card",
        title,
        body: expect.stringContaining(PUSHED_CARD_LINE),
      })),
    );
    for (const post of service.posts)
      expect(JSON.stringify([post.path, post.headers, post.body.toString("latin1")])).not.toMatch(
        /harbour|tide/i,
      );

    // The page's own worker shows them, and tells the computer, which Settings then says.
    // Accepted by the push service is not shown: the row still says none was.
    await expect(row).toContainText(m.devicesBrowserNotifyOn());
    for (const card of cards) await pushes.deliver(card);
    const [worker] = context.serviceWorkers();
    if (!worker) throw new Error("the page's worker is not running");
    await expect
      .poll(async () => (await shownNotifications(worker)).map((each) => each.title).sort())
      .toEqual([FIRST_AWAY, SECOND_AWAY]);
    await expect(row.locator("[data-browser-notifications=on]")).toContainText(
      m.devicesBrowserNotifyShown({ when: "" }).trim(),
    );

    // Pressed with no tab open: a new one opens on that card, whose name leaves the address.
    const address = await pressNotification(worker, FIRST_AWAY);
    expect(address).toMatch(/^\/\?card=/);
    const opened = await context.newPage();
    await opened.goto(`${origin}${address}`);
    await expect(shownCard(opened, FIRST_AWAY)).toBeVisible({ timeout: 30_000 });
    expect(new URL(opened.url()).search).toBe("");
    // Pressed with that tab open: the same tab goes to the other card.
    expect(await pressNotification(worker, SECOND_AWAY)).toBeNull();
    await expect(shownCard(opened, SECOND_AWAY)).toBeVisible();

    // Remove: the subscription leaves the computer, the browser forgets its worker, and no card follows.
    await openDevices(page);
    const saved = () =>
      Object.keys(
        JSON.parse(readFileSync(join(userDataDir, "browsers", "push.json"), "utf8")).browsers,
      );
    expect(saved()).toHaveLength(1);
    const remove = row.getByRole("button");
    await remove.scrollIntoViewIfNeeded();
    await pressKey(remove, "Enter");
    await expect(row).toHaveCount(0);
    await expect(opened.getByText(m.devicesBrowserPageRemoved())).toBeVisible();
    await expect.poll(saved).toEqual([]);
    await expect.poll(() => pushes.registrations()).toEqual([]);
    await pressKey(page.locator("body"), "Escape");
    await ask(page, AFTER_REMOVE);
    await expect(shownCard(page, AFTER_REMOVE)).toBeAttached({ timeout: 30_000 });
    expect(service.posts).toHaveLength(2);
  } finally {
    await browser?.close();
    await launched.close();
    await service.close();
  }
});
