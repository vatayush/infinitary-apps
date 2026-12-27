import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";

const FILE = join(process.cwd(), "live-proof.txt");
export const say = (line = "") => appendFileSync(FILE, `${line}\n`);
/** Writes what was seen beside what was expected, and fails the scenario at its end when they differ. */
export const must = (label: string, got: unknown, want: unknown) => {
  const same = JSON.stringify(got) === JSON.stringify(want);
  say(`  ${same ? "ok   " : "WRONG"} ${label}: ${JSON.stringify(got)}${same ? "" : ` (wanted ${JSON.stringify(want)})`}`);
  expect.soft(got, label).toEqual(want);
};
export const scenario = (id: string, title: string) => say(`\n=== ${id} | ${title}`);
