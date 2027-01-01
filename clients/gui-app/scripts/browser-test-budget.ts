#!/usr/bin/env node
/**
 * The browser regressions' per-test budget, read from one shard's JSON report.
 * A test over it fails the shard unless `browser-tests/test-budget-allowlist.json`
 * names it with the reason its time is the claim; the list's key is
 * `<file> › <describes and title>`, as this prints it. Time a test merely waits
 * is cut, not listed: see "Wait for a condition" in `browser-tests/README.md`.
 *
 * Some runners are about twice as slow as others. On such a one the budget grows
 * by how much longer the shard's other files took than `test-timings.json` says.
 *
 *   node scripts/browser-test-budget.ts test-results.json
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  reportedTests,
  type JsonReport,
  type ReportedTest,
} from "./browser-test-report.ts";
import { TIMINGS_PATH, type FileTimings } from "./browser-test-shard-plan.ts";
import { fileTimings } from "./browser-test-timings.ts";

const BUDGET_SECONDS = 20;

/** Fewer other files than this say nothing about the runner. */
const MIN_FILES_FOR_PACE = 3;

/** A usual runner measures up to about 1.35 times the recorded times. */
const SLOW_RUNNER_PACE = 1.4;

/** However slow the runner, the budget grows no further than this. */
const MAX_PACE = 1.8;

/**
 * How many times the budget of a test in `file` is stretched: 1, unless the
 * runner was clearly slow. The runner's pace is the median over the shard's
 * files without `file`, so a slow file can't raise its own budget and a single
 * outdated time seldom moves another's.
 */
function budgetStretch(
  file: string,
  measured: FileTimings,
  recorded: Readonly<Partial<FileTimings>>,
): number {
  const paces = Object.entries(measured)
    .flatMap(([other, seconds]) => {
      const usual = recorded[other];
      return other === file || usual === undefined || usual === 0
        ? []
        : [seconds / usual];
    })
    .sort((a, b) => a - b);
  if (paces.length < MIN_FILES_FOR_PACE) return 1;
  // The lower of the two middle ones when their number is even.
  const pace = paces[Math.floor((paces.length - 1) / 2)];
  return pace < SLOW_RUNNER_PACE ? 1 : Math.min(pace, MAX_PACE);
}

/** One line per problem; none when the shard is within budget. */
export function budgetProblems(
  report: JsonReport,
  allowlist: Readonly<Record<string, string>>,
  recorded: Readonly<Partial<FileTimings>>,
): string[] {
  const tests = reportedTests(report);
  const measured = fileTimings([report]);
  const keyOf = (test: ReportedTest): string => `${test.file} › ${test.name}`;
  const keys = new Set(tests.map(keyOf));
  const files = new Set(tests.map((test) => test.file));
  const overBudget = tests
    .filter((test) => !(keyOf(test) in allowlist))
    .flatMap((test) => {
      const stretch = budgetStretch(test.file, measured, recorded);
      const budget = BUDGET_SECONDS * stretch;
      if (test.seconds <= budget) return [];
      const runner = stretch === 1 ? "" : " of this slow runner";
      return [
        `${test.seconds.toFixed(1)} s, over the ${String(Math.round(budget))} s budget${runner}: ${keyOf(test)}`,
      ];
    });
  // A shard sees only its own files, so only those can prove an entry stale.
  const stale = Object.keys(allowlist)
    .filter((key) => files.has(key.split(" › ")[0]) && !keys.has(key))
    .map((key) => `allowlisted, but no such test ran: ${key}`);
  return [...overBudget, ...stale];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reportPath = process.argv.at(2);
  if (reportPath === undefined) {
    throw new Error("usage: browser-test-budget.ts <test-results.json>");
  }
  const allowlistPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "../browser-tests/test-budget-allowlist.json",
  );
  const problems = budgetProblems(
    JSON.parse(readFileSync(reportPath, "utf8")) as JsonReport,
    JSON.parse(readFileSync(allowlistPath, "utf8")) as Record<string, string>,
    JSON.parse(readFileSync(TIMINGS_PATH, "utf8")) as FileTimings,
  );
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.exit(1);
  }
}
