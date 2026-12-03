/**
 * Released-peer compatibility gate CLI.
 *
 *   bun run protocol/scripts/compat/check-protocol-compat.ts \
 *     --mine /tmp/surfaces/working-tree.json \
 *     --baseline host-v1.1.4=/tmp/surfaces/host-v1.1.4.json \
 *     --baseline cli-v1.1.4=/tmp/surfaces/cli-v1.1.4.json
 *
 * Each `--baseline` is `<label>=<surface.json path>` dumped from an immutable
 * released tag by `dump-protocol-surface.ts`. Exits non-zero when any baseline
 * has a blocking finding (a divergence with no reviewed entry in
 * `compat-exceptions.json`). Only ever runs in the working tree - baselines
 * are data, so old tags never need this file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RELEASED_FLOOR_MINIMUM_EPOCH } from "../../src/host/released-floor";
import {
  checkBaselineSurfaceCompatibility,
  parseCompatExceptionsFile,
  protocolSurfaceSchema,
  type CompatFinding,
  type ParsedProtocolSurface,
  type SurfaceAdmission,
  type SurfaceCompatibilityResult,
} from "../../src/framework/surface-compat";

type BaselineArg = {
  readonly label: string;
  readonly path: string;
  readonly clientEpoch: number;
};

const USAGE =
  "Usage: check-protocol-compat [--json] --mine <surface.json> --baseline <label>=<surface.json> --baseline-epoch <label>=<epoch> [...]";

function parseArgs(argv: readonly string[]): {
  minePath: string;
  baselines: BaselineArg[];
  json: boolean;
} {
  let minePath: string | null = null;
  let json = false;
  const surfaces: { label: string; path: string }[] = [];
  const epochs = new Map<string, number>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--mine") {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(USAGE);
      }
      minePath = value;
      index += 1;
      continue;
    }
    if (arg === "--baseline") {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(USAGE);
      }
      index += 1;
      const separator = value.indexOf("=");
      if (separator <= 0) {
        throw new Error(`--baseline expects <label>=<path>, got '${value}'`);
      }
      surfaces.push({
        label: value.slice(0, separator),
        path: value.slice(separator + 1),
      });
      continue;
    }
    if (arg === "--baseline-epoch") {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(USAGE);
      }
      index += 1;
      const separator = value.indexOf("=");
      const epoch = Number(value.slice(separator + 1));
      if (separator <= 0 || !Number.isSafeInteger(epoch) || epoch < 1) {
        throw new Error(
          `--baseline-epoch expects <label>=<positive integer>, got '${value}'`,
        );
      }
      epochs.set(value.slice(0, separator), epoch);
      continue;
    }
    throw new Error(`Unknown argument '${arg}'`);
  }
  if (minePath === null || surfaces.length === 0) {
    throw new Error(USAGE);
  }
  // Every baseline names its epoch: one without would be checked against the
  // full surface or the status-only one by accident, and either is a guess.
  const baselines = surfaces.map((surface) => {
    const clientEpoch = epochs.get(surface.label);
    if (clientEpoch === undefined) {
      throw new Error(`--baseline ${surface.label} has no --baseline-epoch`);
    }
    return { ...surface, clientEpoch };
  });
  return { minePath, baselines, json };
}

function readSurface(path: string): ParsedProtocolSurface {
  try {
    return protocolSurfaceSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to read protocol surface at '${path}': ${detail}`);
  }
}

function formatFinding(finding: CompatFinding): string {
  const location = [
    `${finding.family} `,
    finding.method,
    finding.version === null ? null : `@${finding.version}`,
    finding.payload === null ? null : ` ${finding.payload}`,
    finding.path === null ? null : ` at ${finding.path}`,
  ]
    .filter((part): part is string => part !== null)
    .join("");
  const suffix = finding.excepted ? " [excepted]" : "";
  return `  [${finding.severity.toUpperCase()}] ${location}${suffix}\n      ${finding.detail}`;
}

/**
 * A surface that records the epoch of the build it was dumped from must agree
 * with the epoch given for it: a disagreement means the two name different
 * builds, and either guess could hold a baseline to the wrong surface.
 */
function admissionOf(
  baseline: BaselineArg,
  surface: ParsedProtocolSurface,
): SurfaceAdmission {
  const built = surface.clientCompatibilityEpoch;
  if (built !== null && built !== baseline.clientEpoch) {
    throw new Error(
      `${baseline.label}: its surface records client epoch ${String(built)}, but --baseline-epoch gives ${String(baseline.clientEpoch)}`,
    );
  }
  return {
    theirsClientEpoch: baseline.clientEpoch,
    releasedFloorMinimumEpoch: RELEASED_FLOOR_MINIMUM_EPOCH,
  };
}

const { minePath, baselines, json } = parseArgs(process.argv.slice(2));
const mine = readSurface(minePath);
const exceptionsPath = join(import.meta.dirname, "compat-exceptions.json");
const { exceptions } = parseCompatExceptionsFile(
  JSON.parse(readFileSync(exceptionsPath, "utf8")),
);

function checkBaseline(baseline: BaselineArg): SurfaceCompatibilityResult {
  const theirs = readSurface(baseline.path);
  return checkBaselineSurfaceCompatibility({
    mine,
    theirs,
    theirsLabel: baseline.label,
    exceptions,
    admission: admissionOf(baseline, theirs),
  });
}

if (json) {
  const perBaseline = baselines.map((baseline) => ({
    baseline: baseline.label,
    ...checkBaseline(baseline),
  }));
  process.stdout.write(
    `${JSON.stringify({ results: perBaseline }, null, 2)}\n`,
  );
  // Setting exitCode (rather than calling exit()) lets the process end
  // naturally once stdout has actually flushed - exit() can truncate a
  // pending write when stdout is a pipe, as it is in CI.
  process.exitCode = perBaseline.some((result) => result.blocking.length > 0)
    ? 1
    : 0;
} else {
  let blockingTotal = 0;
  for (const baseline of baselines) {
    const result = checkBaseline(baseline);
    const advisory = result.findings.filter(
      (finding) => finding.severity === "advisory",
    ).length;
    const excepted = result.findings.filter(
      (finding) => finding.excepted,
    ).length;
    if (result.findings.length === 0) {
      console.log(`✓ ${baseline.label}: compatible`);
      continue;
    }
    if (result.blocking.length === 0) {
      console.log(
        `✓ ${baseline.label}: compatible (${advisory} advisory, ${excepted} excepted)`,
      );
      continue;
    }
    blockingTotal += result.blocking.length;
    console.log(
      `✗ ${baseline.label}: ${result.blocking.length} blocking finding(s) (+${advisory} advisory, +${excepted} excepted)`,
    );
    for (const finding of result.blocking) {
      console.log(formatFinding(finding));
    }
  }

  if (blockingTotal > 0) {
    console.log(
      `\nProtocol is INCOMPATIBLE with released peers (${blockingTotal} blocking finding(s)).\n` +
        "A released peer would fail against this tree. Fold new capabilities into a\n" +
        "{ major, minor } bump of an existing method (see the RPC backward-compat\n" +
        "decision log); never add or remove handshake method names, and never change\n" +
        "wire schemas at an already-released version.",
    );
    process.exitCode = 1;
  } else {
    console.log(
      "\nProtocol surface is compatible with every checked baseline.",
    );
  }
}
