#!/usr/bin/env node
/**
 * Writes `test-timings.json` with the heavy Vitest suites (8 s and above) that
 * `vitest-shard-sequencer.ts` spreads across `--shard=k/N` and starts first.
 * From `clients/gui-app`, with the id of a `test.yml` run whose gui-app shards
 * all passed:
 *
 *   gh run download <run id> --repo traycerai/traycer \
 *     --pattern 'junit-traycer-clients-gui-app-*-of-*' --dir /tmp/gui-junit
 *   bun scripts/vitest-timings.ts /tmp/gui-junit
 *
 * Refresh it when a run's slowest shard is well above its median one: that is
 * what a slow suite added since the last refresh looks like. Nothing breaks in
 * the meantime; a stale file costs balance, never coverage.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { junitFileDurationsMs } from "../../../protocol/scripts/test-budget.ts";
import {
  type FileTimings,
  VITEST_TIMINGS_PATH,
} from "./browser-test-shard-plan.ts";

const UNHANDLED_ERRORS_SUITE = "vitest unhandled errors";
const WHOLE_RUN_MIN_FILES = 1_000;
const HEAVY_FILE_MIN_SECONDS = 8;

function collectJunitSuites(reportsXml: readonly string[]): {
  readonly measuredFiles: number;
  readonly heavyTimings: FileTimings;
} {
  const sums = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const xml of reportsXml) {
    for (const [name, ms] of junitFileDurationsMs(xml)) {
      if (name === UNHANDLED_ERRORS_SUITE) continue;
      const normalized = name.split("\\").join("/");
      sums.set(normalized, (sums.get(normalized) ?? 0) + ms / 1_000);
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
  }
  const heavyTimings = Object.fromEntries(
    [...sums.entries()]
      .map(
        ([file, sum]) =>
          [
            file,
            Math.round((sum / (counts.get(file) ?? 1)) * 10) / 10,
          ] as const,
      )
      .filter(([, seconds]) => seconds >= HEAVY_FILE_MIN_SECONDS)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
  return { measuredFiles: sums.size, heavyTimings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv.at(2);
  if (root === undefined) {
    throw new Error("usage: vitest-timings.ts <downloaded junit artifacts>");
  }
  const reportsXml = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith("test-junit.xml"))
    .map((name) => readFileSync(join(root, name), "utf8"));
  const { measuredFiles, heavyTimings } = collectJunitSuites(reportsXml);
  if (measuredFiles < WHOLE_RUN_MIN_FILES) {
    throw new Error(
      `${String(measuredFiles)} files measured: that is not a whole run's JUnit reports`,
    );
  }
  writeFileSync(
    VITEST_TIMINGS_PATH,
    `${JSON.stringify(heavyTimings, null, 2)}\n`,
  );
  process.stdout.write(
    `${String(Object.keys(heavyTimings).length)} heavy files (>= ${String(HEAVY_FILE_MIN_SECONDS)} s, of ${String(measuredFiles)} measured) written to ${VITEST_TIMINGS_PATH}\n`,
  );
}
