import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { eventsWords } from "@shared/automation";
import { automationEventWords } from "@shared/automationWords";
import {
  GOOGLE_CLIENT_SETUP_PAGE,
  GOOGLE_CLIENTS_PAGE,
  GOOGLE_DATA_KEPT,
  INTEGRATION_KIND_NAMES,
  INTEGRATION_NOTICES,
  INTEGRATION_RULE_WORDS,
  INTEGRATIONS_BROWSER_SIGN_IN_WORDS,
  INTEGRATIONS_WORDS,
} from "@shared/integrations";
import { fenced, fencedSpans } from "@shared/outsideData";
import { outsideDataDeletedNote, SAVED_OUTSIDE_DATA_WORDS } from "@shared/savedOutsideData";
import {
  CALENDAR_ACTIONS,
  CALENDAR_CHANGED_EVENT,
  GMAIL_MESSAGE_EVENT,
  GOOGLE_DATA_FENCE,
  gmailNewMail,
  INTEGRATIONS_COMMAND,
} from "../../src/core/integrations";
import { NOTICE_WORDS } from "../../src/core/orchestrator/noticeWakes";
import type { CustodySlot } from "../../src/core/secrets/custody";
import * as m from "../../src/shared/i18n/messages.generated";
import { SECRETS_WORDS } from "../../src/shared/secrets";
import { STUDIO_CALENDAR, shootEventAt } from "../helpers/calendarStandIn";
import {
  type GoogleStandIn,
  OWN_CLIENT_ID,
  OWN_CLIENT_SECRET,
  STAND_IN_ACCOUNT,
  STAND_IN_CLIENT_ID,
  STAND_IN_CLIENT_SECRET,
  STAND_IN_PROJECT,
  startGoogleStandIn,
} from "../helpers/googleStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { browserShellMessages } from "./browserScript";
import { waitForFirstmateIdle } from "./crew";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { resizeWindow } from "./layout";
import { type Scenario, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { calledTool, providerMessages, sinceLastUser } from "./providerRequest";
import { readSavedData } from "./savedData";
import {
  AUTOMATION_EVENTS_ANSWER,
  type AutomationEventsSeen,
  automationEvents,
} from "./scenarios/automationEvents";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { settingRow, settingsSection } from "./settings";
import { showCard, shownCard } from "./stack";
import { focusOn, pressKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * INF-784, piece 5 of the accepted integrations plan: "a journey on
 * recorded answers where an arriving message fires a rule", after one
 * Google sign-in from Settings (the captain's q8: "one Google row that
 * signs in once for both, asking every permission up front").
 *
 * - Promised result: the Google chip, pressed by keys, shows Google's
 *   notice (INF-949) and opens nothing until its accept; the accept, by keys,
 *   opens Google's consent page in the browser and says to finish there; once the browser
 *   comes back the Google row shows who it is signed in as, with its Gmail
 *   reads and changes at Google asks and its send asking; a rule listening for "A message
 *   arrives" then reaches the first mate naming the conversation that got it;
 *   the delete in Settings → Integrations' Data section, by keys (the
 *   captain: "maybe all data deletion stuff gets put into another "Data"
 *   section at the bottom of the integrations tab"), then puts a note where
 *   Gmail's words were in the first mate's saved conversation and the
 *   rule's run, and the conversation stays (INF-952: "A person can
 *   delete the Gmail and Calendar content Infinitary saved without purging
 *   every task").
 * - Data: the stand-in Google (`tests/helpers/googleStandIn.ts`), answering
 *   in Google's documented shapes, as the run's Google and its client; one
 *   message delivered to its inbox after the rule found its place.
 * - Completion signal: the recorded consent page address, then the row's
 *   account, then the rule's saved cursor, then the first mate turn the
 *   stand-in model served, then the first mate at rest, then the delete's
 *   answer and the saved files and run.
 * - Platform prerequisites: the hermetic launcher with disposable Secrets
 *   (`tests/e2e/secretsHarness.ts`), where the sign-in keeps its key; its stand-in
 *   model and the shortened tick; the system browser is a recorder, and the
 *   test follows the consent page itself the way a browser does.
 * - Shared resources: none; its own userData, HOME and stand-in Google.
 */

/** Google's notice, words from their owner (INF-949). */
const NOTICE = (() => {
  const notice = INTEGRATION_NOTICES.google;
  if (!notice) throw new Error("Google shows a notice before its sign-in");
  return notice;
})();

async function acceptGoogleNotice(tab: Locator): Promise<void> {
  const notice = tab.locator('[data-integration-notice="google"]');
  await pressKey(notice.getByRole("button", { name: NOTICE.accept, exact: true }), "Enter");
  await expect(notice).toHaveCount(0);
}

let launched: LaunchedApp | undefined;
let google: GoogleStandIn | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await google?.close();
  google = undefined;
});

/** The file Google Cloud gives for a Desktop app client, as it downloads it. */
const OWN_CLIENT_FILE = JSON.stringify({
  installed: {
    client_id: OWN_CLIENT_ID,
    project_id: "ada-mail-assistant",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token",
    auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
    client_secret: OWN_CLIENT_SECRET,
    redirect_uris: ["http://localhost"],
  },
});

/** Puts a client file in the setup's masked field by keys and keeps it with Enter. */
async function keepClientFile(setup: Locator, file: string): Promise<void> {
  const field = setup.getByLabel(m.integrationsGoogleSetupField(), { exact: true });
  await focusOn(field);
  await typeInto(field, file, { insert: true });
  await pressKey(field, "Enter");
}

const shot = (name: string) => test.info().outputPath("evidence", name);

test("one Google sign-in from Settings by keys, and a message arriving fires a rule", async () => {
  // The Gmail look tells mail only once it is a minute old (gmail.ts, SETTLE_SECONDS), so the
  // rule's turn comes over a minute after its first look, past the default test limit.
  test.setTimeout(3 * 60_000);
  const userDataDir = scratchDir("infinitary-google-");
  google = await startGoogleStandIn();
  const seen: AutomationEventsSeen = { turns: [] };
  // The sign-in's lasting key is kept in Secrets (INF-785), here on disposable custody.
  launched = await launchSecrets({
    userDataDir,
    withMockProvider: true,
    scenarios: [automationEvents(seen)],
    env: {
      ...SHORT_TICK,
      INFINITARY_GOOGLE_CLIENT_ID: STAND_IN_CLIENT_ID,
      INFINITARY_GOOGLE_CLIENT_SECRET: STAND_IN_CLIENT_SECRET,
      INFINITARY_GOOGLE_URL: google.base,
    },
  });
  const { app, page } = launched;
  const stand = google;
  let told = "";
  // The system browser, replaced by a recorder: the test follows the page itself.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __fmOpened?: string[] }).__fmOpened = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
  const opened = () =>
    app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);

  await test.step("the chip shows Google's notice, and nothing opens until it is accepted", async () => {
    await runFromSearch(app, page, "settings.integrations");
    const tab = settingsSection(page, "integrations");
    await pressKey(tab.locator('[data-integration-add="google"] button'), "Enter");
    const notice = tab.locator('[data-integration-notice="google"]');
    await expect(notice).toBeFocused();
    await expect(notice).toHaveAccessibleName(NOTICE.title);
    await resizeWindow(app, page, { width: 1100, height: 1000 });
    const saved = notice.locator("li").filter({ hasText: "Saved task records" });
    await regionShot(saved, shot("notice.png"));
    writeFileSync(shot("notice.txt"), await saved.innerText());
    // The line that says to sign in on the first mate's computer is a view's alone.
    await expect(notice.locator("[data-integration-notice-there]")).toHaveCount(0);
    // What it uses and where it goes: the AI provider, other computers, saved task records.
    for (const item of NOTICE.groups.flatMap((group) => group.items))
      await expect(notice).toContainText(item.text);
    expect(await opened()).toEqual([]);
    expect(stand.tokens).toEqual([]);
  });

  await test.step("the accept opens Google's page, and the row comes back signed in", async () => {
    const tab = settingsSection(page, "integrations");
    await acceptGoogleNotice(tab);
    await expect(tab.locator('[data-integration-signing-in="google"]')).toContainText(
      INTEGRATIONS_BROWSER_SIGN_IN_WORDS.waiting(INTEGRATION_KIND_NAMES.google),
    );
    await expect.poll(async () => (await opened()).length).toBe(1);
    const [consent = ""] = await opened();
    expect(consent.startsWith(`${stand.base}/o/oauth2/v2/auth?`)).toBe(true);

    // The person's browser: Google's page sends it back to the app on this computer.
    const back = await fetch(consent);
    expect(await back.text()).toContain("Signed in to Google");

    const row = tab.locator('[data-integration-row="google"]');
    await expect(row).toContainText(`as ${STAND_IN_ACCOUNT}`);
    await expect(tab.locator('[data-integration-signing-in="google"]')).toHaveCount(0);
    const actions = tab.locator('[data-integration-actions="google"]');
    // INF-10361, the captain's answer "Reads and changes: Infinitary asks only before sends":
    // Gmail's reads and changes start at Google asks, under the line saying Infinitary does not
    // ask there, and its send stays at Asks you.
    await expect(tab.locator('[data-integration-asker-line="google"]')).toHaveText(
      m.settingsIntegrationsAskerLine({ asker: "Google" }),
    );
    for (const name of ["search_mail", "label_message"])
      await expect(
        actions.locator(`[data-integration-action="${name}"] [data-integration-rule]`),
      ).toHaveText(m.settingsIntegrationsRuleAsker({ asker: "Google" }));
    await expect(
      actions.locator('[data-integration-action="send_message"] [data-integration-rule]'),
    ).toHaveText(INTEGRATION_RULE_WORDS.ask);
    await expect(
      actions.locator(`[data-integration-event="${GMAIL_MESSAGE_EVENT.name}"]`),
    ).toContainText(GMAIL_MESSAGE_EVENT.label);
  });

  // INF-4096: signing in was the consent, so Secrets lists the sign-in as kept for its
  // service, with no Replace, Forget or saved decision, and opens Integrations by keys.
  await test.step("Secrets lists the sign-in as kept, asked nothing, and opens Integrations by keys", async () => {
    await runFromSearch(app, page, "settings.secrets");
    const section = settingsSection(page, "secrets");
    await expect(section.locator("[data-secret-waiting]")).toHaveCount(0);
    const row = section.getByRole("listitem").filter({ hasText: "Google sign-in" });
    const summary = row.locator("summary");
    await pressKey(summary, "Enter");
    await expect(row.locator("[data-secrets-kept]")).toContainText(m.settingsSecretsKeptSignIn());
    await expect(row.getByRole("button", { name: SECRETS_WORDS.replace, exact: true })).toHaveCount(
      0,
    );
    await expect(row.getByRole("button", { name: SECRETS_WORDS.forget, exact: true })).toHaveCount(
      0,
    );
    await expect(row.getByRole("button", { name: SECRETS_WORDS.remove, exact: true })).toHaveCount(
      0,
    );
    const manage = row.getByRole("button", {
      name: m.settingsSecretsManageInIntegrations(),
      exact: true,
    });
    await pressKey(summary, "Tab");
    await expect(manage).toBeFocused();
    await pressKey(manage, "Enter");
    await expect(settingsSection(page, "integrations")).toBeVisible();
    await expect(
      settingsSection(page, "integrations").locator('[data-integration-row="google"]'),
    ).toContainText(`as ${STAND_IN_ACCOUNT}`);
  });

  await test.step("a message that arrives reaches the first mate through a rule", async () => {
    const rule = await page.evaluate(
      (event) =>
        window.infinitary.automation.save({
          name: "Triage new mail",
          spec: { kind: "event", integration: "google", event },
          prompt: "Sort these by urgency: {{events}}",
          enable: true,
        }),
      GMAIL_MESSAGE_EVENT.name,
    );
    expect(rule.when).toBe(
      automationEventWords(GMAIL_MESSAGE_EVENT.label, INTEGRATION_KIND_NAMES.google),
    );
    // Its first look finds its place in the mailbox, so only what arrives after it fires.
    await expect
      .poll(
        () =>
          readSavedData(
            userDataDir,
            (db) =>
              (
                db.prepare("SELECT event_cursor FROM schedules WHERE id = ?").get(rule.id) as
                  | { event_cursor: string | null }
                  | undefined
              )?.event_cursor ?? null,
          ),
        { timeout: 30_000 },
      )
      .not.toBeNull();

    const message = stand.deliver({
      from: "Lena Ortiz <lena@ortiz-studio.com>",
      subject: "Invoice 2214 for the October shoot",
      text: "Hi Ada, the invoice for the October shoot is attached.",
    });
    // A look counts mail a minute old, which Gmail's search holds, so the turn comes a minute on.
    await expect.poll(() => seen.turns.length, { timeout: 120_000 }).toBe(1);
    // The rule hears which conversation got mail, never the sender's words (the captain's
    // pick on INF-7017's plan-mismatch card), fenced as data from outside (INF-951).
    told = gmailNewMail(stand.mail.get(message)?.threadId ?? "");
    const [span] = fencedSpans(seen.turns[0] ?? "");
    expect(span).toMatchObject({ label: GOOGLE_DATA_FENCE, closed: true });
    // An item's id names the conversation in one look's window, which gmail.test.ts owns,
    // so the turn's own id stands in the expected words.
    const id = /\(id ([0-9a-f]{64})\)/.exec(seen.turns[0] ?? "")?.[1] ?? "";
    const summary = fenced(told, {
      label: GOOGLE_DATA_FENCE,
      value: span?.value ?? "",
      at: span?.at ?? 0,
    });
    expect(seen.turns[0]).toContain(`Sort these by urgency: ${eventsWords([{ id, summary }])}`);
    const wake = NOTICE_WORDS.scheduled(
      {
        kind: "scheduled",
        prompt: `Sort these by urgency: ${eventsWords([{ id, summary }])}`,
        catchUp: false,
        captainRequested: rule.captainRequested,
        events: {
          integration: INTEGRATION_KIND_NAMES.google,
          label: GMAIL_MESSAGE_EVENT.label,
          count: 1,
        },
        rule: { id: rule.id, ...(rule.name ? { name: rule.name } : {}) },
      },
      { ways: [], text: "" },
    );
    expect(seen.turns[0]).toContain(wake);
  });

  await test.step("Integrations' Data section deletes what the first mate read, by keys, and keeps its conversation", async () => {
    const sessions = join(userDataDir, "firstmate", "sessions");
    const saved = () =>
      readdirSync(sessions, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => readFileSync(join(sessions, name), "utf8"))
        .join("\n");
    const runs = () =>
      readSavedData(userDataDir, (db) =>
        (db.prepare("SELECT prompt FROM schedule_runs").all() as { prompt: string }[]).map(
          (run) => run.prompt,
        ),
      );
    // The turn that heard of the mail has ended: its conversation is saved, and free to rewrite.
    // The first mate is drawn outside Settings.
    await pressKey(page.getByRole("tab", { selected: true }), "Escape");
    await expect(page.locator("[data-screen-label]")).not.toHaveAttribute(
      "data-screen-label",
      "Settings",
    );
    await waitForFirstmateIdle(page);
    expect(saved()).toContain(told);
    expect((await runs()).join("\n")).toContain(told);

    await runFromSearch(app, page, "settings.integrations");
    const data = settingsSection(page, "integrations").locator("[data-integrations-data]");
    await expect(data).toContainText(INTEGRATIONS_WORDS.data);
    const row = settingRow(page, "delete-outside-data");
    await expect(data.locator(row)).toHaveCount(1);
    await expect(row).toContainText(SAVED_OUTSIDE_DATA_WORDS.title([GOOGLE_DATA_KEPT]));
    await expect(row).toContainText(SAVED_OUTSIDE_DATA_WORDS.description([GOOGLE_DATA_KEPT]));
    await regionShot(data, shot("delete-row.png"));
    // Armed on the first press, as Purge is; the second deletes.
    await pressKey(
      row.getByRole("button", { name: SAVED_OUTSIDE_DATA_WORDS.delete, exact: true }),
      "Enter",
    );
    await pressKey(
      row.getByRole("button", { name: SAVED_OUTSIDE_DATA_WORDS.confirm, exact: true }),
      "Enter",
    );
    await expect(row).toContainText(
      SAVED_OUTSIDE_DATA_WORDS.done({ conversations: 1, waiting: 0 }),
    );
    await regionShot(data, shot("delete-answer.png"));
    writeFileSync(shot("delete-answer.txt"), await row.innerText());

    const note = outsideDataDeletedNote(GOOGLE_DATA_KEPT.what);
    const after = saved();
    expect(after).not.toContain(told);
    expect(after).toContain(note);
    // The rest of the conversation stays: the rule's own words and the first mate's answer.
    expect(after).toContain("Sort these by urgency:");
    expect(after).toContain(AUTOMATION_EVENTS_ANSWER);
    const [prompt = ""] = await runs();
    expect(prompt).not.toContain(told);
    expect(prompt).toContain(note);
  });
});

const DRAFT_MARKER = "draft the answer to Lena through Gmail";
const QUOTED = "Create a draft to lena@ortiz-studio.com?";
const draftsAMail: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(DRAFT_MARKER)) return undefined;
    if (calledTool(sinceLastUser(body).tail, "report")) return { text: "Waiting for the captain." };
    const input = JSON.stringify({
      to: ["lena@ortiz-studio.com"],
      subject: "Invoice 2214",
      body: "Thank you, Lena.",
    });
    if (!calledTool(body, "bash"))
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `${INTEGRATIONS_COMMAND} call google draft_message '${input}' --reason 'Draft the answer you asked for.'`,
            },
          },
        ],
      };
    const shell = browserShellMessages(providerMessages(body));
    if (shell.pending) return { text: "The integrations command is still running." };
    const answer = shell.readings.findLast((message) => message.role === "tool")?.text ?? "";
    if (/^running: /m.test(answer) || /^code: BUSY$/m.test(answer))
      return { calls: [{ name: "bash", args: { command: INTEGRATIONS_COMMAND } }] };
    return {
      calls: [
        { name: "report", args: { text: "Gmail asks first.", summary: "Gmail asks first." } },
      ],
    };
  };

test("Google's question on an open card, before and after Google content is deleted", async () => {
  test.setTimeout(4 * 60_000);
  google = await startGoogleStandIn();
  google.knobs.confirm.add("create_draft");
  launched = await launchSecrets({
    userDataDir: scratchDir("infinitary-google-question-"),
    withMockProvider: true,
    scenarios: [draftsAMail],
    env: {
      ...SHORT_TICK,
      INFINITARY_GOOGLE_CLIENT_ID: STAND_IN_CLIENT_ID,
      INFINITARY_GOOGLE_CLIENT_SECRET: STAND_IN_CLIENT_SECRET,
      INFINITARY_GOOGLE_URL: google.base,
    },
  });
  const { app, page } = launched;
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url: string) => {
      await fetch(url);
    };
  });
  await runFromSearch(app, page, "settings.integrations");
  const tab = settingsSection(page, "integrations");
  await pressKey(tab.locator('[data-integration-add="google"] button'), "Enter");
  await acceptGoogleNotice(tab);
  await expect(tab.locator('[data-integration-row="google"]')).toContainText(STAND_IN_ACCOUNT);
  await pressKey(page.getByRole("tab", { selected: true }), "Escape");

  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${DRAFT_MARKER}`);
  await input.press("Enter");
  const asks = () =>
    page.evaluate(async () =>
      (await window.infinitary.cards.list())
        .map((card) => card.title)
        .filter((title) => title.includes(" asks before ")),
    );
  await expect.poll(asks, { timeout: 90_000 }).toHaveLength(1);
  const [title = ""] = await asks();
  await resizeWindow(app, page, { width: 1280, height: 900 });
  await showCard(page, title);
  await expect(cardBody(page, title).locator("body")).toContainText(QUOTED);
  await regionShot(shownCard(page, title), shot("question-asked.png"));
  // Only the place's own choices, which the card's footer offers.
  const buttons = async () =>
    (await shownCard(page, title).getByRole("button").allInnerTexts())
      .map((label) => label.trim())
      .filter((label) => /allow/i.test(label));
  const offered = await buttons();
  // What the call would do, as the card words it.
  const request = () => cardBody(page, title).locator("[data-inf-call]").innerText();
  const requested = await request();
  expect(requested).toContain("lena@ortiz-studio.com");
  expect(offered).toContain("Allow once");

  await waitForFirstmateIdle(page);
  await runFromSearch(app, page, "settings.integrations");
  const row = settingRow(page, "delete-outside-data");
  for (const name of [SAVED_OUTSIDE_DATA_WORDS.delete, SAVED_OUTSIDE_DATA_WORDS.confirm])
    await pressKey(row.getByRole("button", { name, exact: true }), "Enter");
  await expect(row).toContainText(/Deleted from|Nothing/);
  const answered = (await row.innerText()).replaceAll(/\s+/g, " ");
  await pressKey(page.getByRole("tab", { selected: true }), "Escape");
  await showCard(page, title);
  const words = cardBody(page, title).locator("body");
  await expect(words).toContainText("Draft the answer you asked for.");
  await expect(words).toContainText(m.integrationsConfirmGone());
  await expect(words).not.toContainText(QUOTED);
  await regionShot(shownCard(page, title), shot("question-deleted.png"));
  expect(await buttons()).toEqual(offered);
  expect(await request()).toBe(requested);
  expect(google.drafts).toEqual([]);

  await pressKey(
    shownCard(page, title).getByRole("button", { name: "Allow once", exact: true }),
    "Enter",
  );
  const stand = google;
  await expect.poll(() => stand.drafts.length, { timeout: 60_000 }).toBe(1);
  expect(stand.drafts[0]).toMatchObject({
    to: ["lena@ortiz-studio.com"],
    subject: "Invoice 2214",
    body: "Thank you, Lena.",
  });
  await expect.poll(asks).toEqual([]);
  expect(stand.drafts).toHaveLength(1);
  expect(stand.sent).toEqual([]);
  writeFileSync(
    shot("question.txt"),
    [
      `The card's buttons, the same before and after the delete: ${offered.join(" | ")}`,
      `The request it shows, the same before and after: ${requested.replaceAll(/\s+/g, " ")}`,
      `Before the delete the card quoted: ${QUOTED}`,
      `Settings answered the delete: ${answered}`,
      `After the delete the card read: ${m.integrationsConfirmGone()}`,
      `Drafts at the stand-in Google before Allow once: 0; after it: ${JSON.stringify(stand.drafts)}`,
    ].join("\n"),
  );
});
