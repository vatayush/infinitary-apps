import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { editsSince, phoneDecision } from "../scripts/affected-phone";
import { HOST_MODULES } from "../scripts/phone-card-modules";
import { bridgeValues, workedOutHosts } from "../scripts/phone-worked-out";
import { scratchDir } from "./helpers/scratchDirs";

// The captain's approved "keep an iPhone pass over worked-out values", from their question why a change left out of a
// batch takes so long to rejoin: a rebuilt change keeps its last iPhone pass when its own hand-written edits are the
// same as at that pass and only the bridge's fingerprint and the card and panel hosts built from it differ. The
// fingerprint is proven by computing it again, and a hand edit anywhere else in its file counts as before.
vi.setConfig({ testTimeout: 60_000 });

const FRAME = "src/shared/plugins/frameScript.ts";
const CARD = "ios/Infinitary/InfinitaryApp/CardAssets/CardHost.generated.js";
const PANEL = "ios/Infinitary/InfinitaryApp/CardAssets/PanelHost.generated.js";
type Files = Record<string, string>;
type Versions = { passPoint: Files; pass: Files; nowPoint: Files; now: Files };

const fingerprint = (script: string) =>
  `sha256-${createHash("sha256").update(script).digest("base64")}`;

/** Commits each case's four versions in one project and answers the files whose pass is kept, case by case. */
function kept(cases: readonly Versions[]): { found: string[]; kept: string[] }[] {
  const folder = scratchDir("phone-worked-out-");
  const git = (args: string[], input = "") =>
    execFileSync("git", args, {
      cwd: folder,
      encoding: "utf8",
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const names = ["passPoint", "pass", "nowPoint", "now"] as const;
  git(["init", "--quiet"]);
  git(
    ["fast-import", "--quiet"],
    cases
      .flatMap((each, at) =>
        names.map((name) =>
          [
            `commit refs/heads/${name}${at}\ncommitter Test <test@example.invalid> 0 +0000\n${data("")}`,
            ...Object.entries(each[name]).map(
              ([path, text]) => `M 100644 inline ${path}\n${data(text)}`,
            ),
          ].join(""),
        ),
      )
      .join(""),
  );
  const values = bridgeValues(folder);
  return cases.map((_, at) => {
    const pass = { point: `passPoint${at}`, head: `pass${at}` };
    const now = { point: `nowPoint${at}`, head: `now${at}` };
    const since = editsSince(git, pass, now);
    const hosts = since.files.filter((path) => path === CARD || path === PANEL);
    return { found: since.files, kept: workedOutHosts(git, pass, now, since, hosts, values) };
  });
}

it("works out the fingerprint this project pins from the version's own sources", () => {
  const root = join(__dirname, "..");
  const pinned = execFileSync("git", ["show", `HEAD:${FRAME}`], { cwd: root, encoding: "utf8" });
  expect(bridgeValues(root)(["HEAD"])).toEqual([/FRAME_BRIDGE_SHA256 = "(.*)"/.exec(pinned)?.[1]]);
});

// The approved plan's own fixtures: the version of each real change whose iPhone check passed and the version it was
// rebuilt as, each with its merge point. Of each version the fixture holds the bridge's module with every module it
// imports, the record of the hosts' modules, package.json and the files edited since the pass outside docs-site/, as
// git held them; a host stands as its blob id, since only whether it differs is read.
describe("the real rebuilds that lost a pass", () => {
  type Rebuild = Record<keyof Versions, { commit: string; files: Record<string, string> }>;
  const { changes, texts } = JSON.parse(
    brotliDecompressSync(
      readFileSync("tests/fixtures/phone-changes/inf-19657-rebuilds.json.br"),
    ).toString(),
  ) as { changes: Record<string, { versions: Rebuild }>; texts: Record<string, string> };
  const read = () => {
    const names = Object.keys(changes);
    const results = kept(
      names.map((name) => {
        const files = (at: keyof Versions) =>
          Object.fromEntries(
            Object.entries(changes[name]!.versions[at].files).map(([path, blob]) => [
              path,
              texts[blob] ?? blob,
            ]),
          );
        return {
          passPoint: files("passPoint"),
          pass: files("pass"),
          nowPoint: files("nowPoint"),
          now: files("now"),
        };
      }),
    );
    return Object.fromEntries(
      results.map(({ found, kept }, at) => {
        const counted = found.filter((path) => !kept.includes(path));
        return [names[at], { kept, inputs: phoneDecision(counted).reasons }];
      }),
    );
  };

  it("keeps the pass of the two only worked-out values changed, and counts the other two's own edits", () => {
    const kit = "ios/Infinitary/InfinitaryKit";
    expect(read()).toEqual({
      "INF-18605": { kept: [CARD, PANEL, FRAME], inputs: [] },
      "INF-16702": { kept: [CARD, PANEL, FRAME], inputs: [] },
      "INF-17608": { kept: [], inputs: ["ios/Infinitary/InfinitaryApp/PhoneTasks.swift"] },
      "INF-15941": {
        kept: [],
        inputs: [
          `${kit}/Sources/InfinitaryKit/PhoneConversation.swift`,
          `${kit}/Sources/InfinitaryKit/ReadOnlySession.swift`,
          `${kit}/Tests/PhoneWeakLinkTests/PhoneWeakLinkTests.swift`,
          "scripts/generate-phone-contract.ts",
          "tests/helpers/phoneCall.ts",
        ],
      },
    });
  });
});

// Formal verification, bounded: a small project whose two hosts bundle the bridge as this project's do, over every set
// of up to two of the edits below made since the pass, with and without main's own edit to the bridge. The rule, from
// the captain's words: a host's pass is kept exactly when the change edited nothing that host is built from since the
// pass, but for a fingerprint that is the one its sources give at both versions.
describe("every small set of edits since a pass", () => {
  // Each edit, and whether it is one a card host or a panel host is built from.
  const EDITS = {
    "another line of the bridge's file": { card: true, panel: true },
    "a wrong fingerprint now": { card: true, panel: true },
    "a wrong fingerprint at the pass": { card: true, panel: true },
    "a piece the bridge splices in": { card: true, panel: true },
    "a module only cards use": { card: true, panel: false },
    "a setting of package.json": { card: true, panel: true },
    "the lockfile": { card: true, panel: true },
    "a generator": { card: true, panel: true },
    "a command of package.json": { card: false, panel: false },
    "a page nothing bundles": { card: false, panel: false },
  } as const;
  type Edit = keyof typeof EDITS;
  const edits = Object.keys(EDITS) as Edit[];
  const sets: Edit[][] = [
    [],
    ...edits.map((edit) => [edit]),
    ...edits.flatMap((first, at) => edits.slice(at + 1).map((second) => [first, second])),
  ];

  /** A version of the small project: main's text of the bridge, whether the change is on it, and its edits since. */
  const version = (main: string, change: boolean, since: readonly Edit[], pin = ""): Files => {
    const has = (edit: Edit) => since.includes(edit);
    const mains = `main ${main}`;
    const own = change ? (has("a piece the bridge splices in") ? "own two" : "own one") : "none";
    const script = `(${mains}) [${own}] ${has("another line of the bridge's file") ? "typed" : ""}`;
    const pinned = pin || fingerprint(script);
    const frame = [
      'import { MAIN } from "./frameMain";',
      'import { OWN } from "@shared/plugins/frameOwn";',
      "",
      `const TAIL: string = "${has("another line of the bridge's file") ? "typed" : ""}";`,
      "",
      "export const FRAME_BRIDGE_SCRIPT = `(${MAIN}) [${OWN}] ${TAIL}`;",
      "",
      "/** The script's own fingerprint. */",
      `export const FRAME_BRIDGE_SHA256 = "${pinned}";`,
      "",
    ].join("\n");
    const card = has("a module only cards use") ? "card two" : change ? "card one" : "card";
    const sideEffects = has("a setting of package.json");
    const lock = `zod${has("the lockfile") ? " patched" : ""}\n`;
    const generator = has("a generator") ? "// two\n" : "// one\n";
    // What the build writes: every input a host has shows in its text.
    const host = (...own: string[]) =>
      [script, "", "", pinned, "", "", ...own, sideEffects, lock, generator].join("\n");
    const bridge = [FRAME, "src/shared/plugins/frameMain.ts", "src/shared/plugins/frameOwn.ts"];
    return {
      [FRAME]: frame,
      "src/shared/plugins/frameMain.ts": `export const MAIN = "${mains}";\n`,
      "src/shared/plugins/frameOwn.ts": `export const OWN = "${own}";\n`,
      "src/renderer/src/cards/card.ts": `export const CARD = "${card}";\n`,
      "package.json": `${JSON.stringify(
        { scripts: { check: has("a command of package.json") ? "two" : "one" }, sideEffects },
        null,
        2,
      )}\n`,
      "pnpm-lock.yaml": lock,
      "scripts/generate-phone-cards.ts": generator,
      "docs/page.md": has("a page nothing bundles") ? "two\n" : "one\n",
      [HOST_MODULES]: JSON.stringify({
        "CardHost.generated.js": [...bridge, "src/renderer/src/cards/card.ts"],
        "PanelHost.generated.js": bridge,
      }),
      [CARD]: host(card),
      [PANEL]: host(),
    };
  };
  const cases = ["one", "two"].flatMap((main) => sets.map((since) => ({ main, since })));
  const stale = fingerprint("typed by hand");
  const results = () =>
    kept(
      cases.map(({ main, since }) => ({
        passPoint: version("one", false, []),
        pass: version(
          "one",
          true,
          [],
          since.includes("a wrong fingerprint at the pass") ? stale : "",
        ),
        nowPoint: version(main, false, []),
        now: version(main, true, since, since.includes("a wrong fingerprint now") ? stale : ""),
      })),
    ).map((result, at) => ({ ...cases[at]!, ...result }));

  it("keeps a differing host's pass exactly when nothing it is built from was edited since", () => {
    const read = results();
    expect(read).toHaveLength(112);
    const wrong = read.flatMap(({ main, since, found, kept }) =>
      (
        [
          ["card", CARD],
          ["panel", PANEL],
        ] as const
      )
        .filter(([, host]) => found.includes(host))
        .filter(([kind, host]) => kept.includes(host) === since.some((edit) => EDITS[edit][kind]))
        .map(([kind]) => ({ main, since, kind })),
    );
    expect(wrong).toEqual([]);
    // Main's edit to the bridge is what makes a rebuild pin a new value, so those cases hold the kept passes.
    const passes = read.filter((each) => each.kept.length);
    expect(passes.map(({ main, since }) => [main, ...since])).toEqual([
      ["two"],
      ["two", "a module only cards use"],
      ["two", "a command of package.json"],
      ["two", "a page nothing bundles"],
      ["two", "a module only cards use", "a command of package.json"],
      ["two", "a module only cards use", "a page nothing bundles"],
      ["two", "a command of package.json", "a page nothing bundles"],
    ]);
    for (const each of passes) expect(each.kept).toContain(FRAME);
  });
});
