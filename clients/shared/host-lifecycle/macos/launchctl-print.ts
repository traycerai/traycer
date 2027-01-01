import { attestTraycerRegistration, type TraycerLabelIds } from "../identity";
import type { ProbeCommandResult } from "../shared/command";
import { combinedOutput } from "../shared/command";
import {
  SMAPPSERVICE_PATH_UNKNOWN,
  SERVICE_MANAGEMENT_JOB_TYPE,
  SERVICE_MANAGEMENT_MANAGED_BY,
  type LabelOwnership,
  type LaunchctlPrintProbe,
  type LaunchdRunState,
  type LwcrEvidence,
  type MacosEvidence,
  type SmAppServiceSignals,
} from "./types";

/**
 * Collect **top-level** `key = value` pairs from `launchctl print` output.
 * First occurrence wins; nested `=>` env lines excluded (macos.ts:465-490).
 *
 * launchctl indents top-level fields with one tab and nested fields with
 * two or more. Accept at most one tab so a nested `path` cannot determine
 * ownership when an SMAppService job omits its top-level path.
 * Drop block openers such as `arguments = {` because they have no value.
 *
 * Value capture uses `.+?` so a bare `key=` with no characters after `=`
 * fails the match entirely (same as today's CLI). A whitespace-only value
 * (`key =   `) does match; we **trim** and drop empty so the empty-value
 * guard is reachable and meaningful for real launchctl-ish shapes.
 */
export function parseLaunchctlPrintFields(
  printOutput: string,
): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  for (const line of printOutput.split("\n")) {
    const match = line.match(
      /^\t?([A-Za-z_][A-Za-z0-9_ ]*?)[ \t]*=(?!>)[ \t]*(.+?)[ \t]*$/,
    );
    if (match === null) continue;
    const key = match[1];
    const rawValue = match[2];
    if (key === undefined || rawValue === undefined) {
      continue;
    }
    const value = rawValue.trim();
    if (value.length === 0) {
      continue;
    }
    // Block opener, not a value.
    if (value === "{") {
      continue;
    }
    if (!fields.has(key)) fields.set(key, value);
  }
  return fields;
}

export function isSmAppServiceLaunchAgentPath(plistPath: string): boolean {
  return /\/[^/]+\.app\/Contents\/Library\/LaunchAgents\//i.test(plistPath);
}

/**
 * Multi-signal SMAppService ownership. Any of:
 * 1. managed_by = com.apple.xpc.ServiceManagement
 * 2. type = Submitted
 * 3. in-bundle LaunchAgents path
 */
export function classifyLabelOwnership(
  fields: ReadonlyMap<string, string>,
  raw: string,
  knownLabels: TraycerLabelIds | null,
  labelId: string | null,
): LabelOwnership {
  const pathRaw = fields.get("path") ?? null;
  const managedBy = fields.get("managed_by");
  const type = fields.get("type");
  const signals: SmAppServiceSignals = {
    managedByServiceManagement: managedBy === SERVICE_MANAGEMENT_MANAGED_BY,
    typeSubmitted: type === SERVICE_MANAGEMENT_JOB_TYPE,
    inBundleLaunchAgentPath:
      pathRaw !== null && isSmAppServiceLaunchAgentPath(pathRaw),
  };

  const isServiceManagement =
    signals.managedByServiceManagement ||
    signals.typeSubmitted ||
    signals.inBundleLaunchAgentPath;

  if (isServiceManagement) {
    return {
      kind: "smappservice",
      path: pathRaw ?? SMAPPSERVICE_PATH_UNKNOWN,
      signals,
    };
  }

  // No SMAppService signals. If we have *some* recognizable job fields,
  // treat as cli-or-other with identity attestation from the same bytes.
  const hasJobShape =
    pathRaw !== null ||
    fields.has("state") ||
    fields.has("pid") ||
    fields.has("program") ||
    type === "LaunchAgent";

  if (!hasJobShape) {
    return {
      kind: "indeterminate",
      cause: "unrecognized-format",
      path: pathRaw,
    };
  }

  const programArgs = extractProgramArgumentsFromPrint(raw);
  const identity = attestTraycerRegistration({
    labelId,
    knownLabels,
    programArguments: programArgs,
    contentTag: null,
    sourceText: raw,
  });

  return {
    kind: "cli-or-other",
    path: pathRaw,
    identity,
  };
}

/**
 * ProgramArguments extraction from `launchctl print` text (annex §2.1.2).
 *
 * Real launchd emits arguments **bare, one per line** inside the block:
 *
 * ```
 * 	arguments = {
 * 		Contents/Library/LaunchAgents/Traycer Host.app/Contents/MacOS/traycer
 * 		host
 * 		start
 * 	}
 * ```
 *
 * Missing bare arguments can leave only the label for attestation. Keep
 * each line intact because a program path can contain spaces.
 *
 * Surrounding double quotes are stripped when present so a quoted generation
 * still reads correctly, and the leading `program arguments = {` spelling is
 * accepted alongside `arguments = {`.
 */
export function extractProgramArgumentsFromPrint(
  raw: string,
): readonly string[] | null {
  const lines = raw.split("\n");
  const openIndex = lines.findIndex((line) =>
    /^\s*(?:program\s+)?arguments\s*=\s*\{\s*$/i.test(line),
  );

  if (openIndex === -1) {
    // Single-line form: `program arguments = { "host" "start" }`.
    const inline = raw.match(/(?:program\s+)?arguments\s*=\s*\{([^}\n]*)\}/i);
    const body = inline?.[1];
    if (body === undefined) return null;
    const tokens = splitInlineArgumentTokens(body);
    return tokens.length > 0 ? tokens : null;
  }

  const tokens: string[] = [];
  for (const line of lines.slice(openIndex + 1)) {
    if (/^\s*\}\s*$/.test(line)) {
      return tokens.length > 0 ? tokens : null;
    }
    const token = stripSurroundingQuotes(line.trim());
    if (token.length === 0) continue;
    tokens.push(token);
  }
  // Block never closed — truncated output is not evidence about arguments.
  return null;
}

function splitInlineArgumentTokens(body: string): readonly string[] {
  const quoted = [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? "");
  if (quoted.length > 0) return quoted;
  return body
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

function stripSurroundingQuotes(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * `has LWCR` is normal for a signed SMAppService agent. Treating it as
 * a mismatch could evict a healthy agent and trigger raw fallback. A bare
 * `lwcr` substring can also occur in a path or argument.
 *
 * Adding a token here requires live `launchctl print` bytes showing it on a
 * job that is actually wedged — never inference from the string's wording.
 */
const LWCR_MISMATCH_MARKERS: readonly string[] = ["needs LWCR update"];

export function parseLaunchdRunState(raw: string): LaunchdRunState {
  const fields = parseLaunchctlPrintFields(raw);
  return {
    jobState: evidenceString(fields, ["state", "job state"]),
    lastExitCode: evidenceNumber(fields, [
      "last exit code",
      "last exit status",
    ]),
    lastExitReason: evidenceString(fields, [
      "last exit reason",
      "last termination reason",
    ]),
    pid: evidenceNumber(fields, ["pid"]),
    runs: evidenceNumber(fields, ["runs"]),
    lwcr: parseLwcrEvidence(raw),
  };
}

/** A plist path proves registration only. Removal needs positive evidence
 * that launchd has no process to interrupt, including during a respawn. */
export function launchdJobRemovalState(
  fields: ReadonlyMap<string, string>,
  raw: string,
  target: string,
): "idle" | "scheduled" | "unknown" {
  const state = fields.get("state")?.toLowerCase();
  const jobState = fields.get("job state")?.toLowerCase();
  const pid = fields.get("pid");
  if (pid !== undefined && pid !== "0") return "unknown";
  const states = [state, jobState].filter((value) => value !== undefined);
  const scheduled = states.includes("spawn scheduled");
  const failed = states.some((value) => /^spawn ?failed$/.test(value));
  const requiresReport = failed || scheduled || states.length === 2;
  if (states.length === 0 && pid !== "0") return "unknown";
  if (
    states.some(
      (value) =>
        !/^(?:spawn ?failed|spawn scheduled|not running|exited)$/.test(value) &&
        !(value === "waiting" && jobState === undefined),
    )
  )
    return "unknown";

  // The advisory parser keeps the first nonempty value. For removal inspect
  // the original top-level keys too, including those after nested blocks.
  const lines = raw.trim().split("\n");
  if (requiresReport || lines[0]?.trim().endsWith(" = {")) {
    if (
      lines.shift()?.trim() !== target + " = {" ||
      lines.pop()?.trim() !== "}"
    )
      return "unknown";
  }
  let depth = 0;
  const seen = new Set<string>();
  for (const line of lines) {
    const text = line.trim();
    if (text === "}") {
      if (--depth < 0) return "unknown";
      continue;
    }
    const key = text.split("=", 1)[0]?.trim().toLowerCase();
    if (
      depth === 0 &&
      key &&
      /pending|requested launch|launch request/.test(key)
    )
      return "unknown";
    const evidence =
      key &&
      [
        "state",
        "job state",
        "pid",
        "path",
        "active count",
        "type",
        "managed_by",
      ].includes(key);
    if (/=\s*\{$/.test(text)) {
      if (depth === 0 && evidence) return "unknown";
      depth++;
      continue;
    }
    if (depth !== 0 || !evidence) continue;
    if (seen.has(key) || !fields.has(key)) return "unknown";
    seen.add(key);
    if ((key === "pid" || key === "active count") && fields.get(key) !== "0")
      return "unknown";
  }
  if (
    depth !== 0 ||
    (state !== undefined && !seen.has("state")) ||
    (jobState !== undefined && !seen.has("job state")) ||
    (pid !== undefined && !seen.has("pid"))
  )
    return "unknown";
  if (!requiresReport) return "idle";

  // A scheduled launch still blocks removal. Only a complete report for
  // the requested job can justify suggesting service removal.
  const label = target.split("/").at(-1);
  const path = fields.get("path");
  if (!seen.has("path") || !path) return "unknown";
  if (/^\(submitted by smd\.[1-9]\d*\)$/.test(path)) {
    if (
      fields.get("type") !== SERVICE_MANAGEMENT_JOB_TYPE ||
      fields.get("managed_by") !== SERVICE_MANAGEMENT_MANAGED_BY ||
      fields.get("active count") !== "0" ||
      !seen.has("managed_by") ||
      !seen.has("type") ||
      !seen.has("active count")
    )
      return "unknown";
  } else if (
    !path.startsWith("/") ||
    !path.endsWith("/Library/LaunchAgents/" + label + ".plist")
  ) {
    return "unknown";
  }
  return scheduled ? "scheduled" : "idle";
}

function evidenceString(
  fields: ReadonlyMap<string, string>,
  keys: readonly string[],
): MacosEvidence<string> {
  for (const key of keys) {
    const v = fields.get(key);
    if (v !== undefined && v.length > 0) {
      return { kind: "observed", value: v };
    }
  }
  return { kind: "absent" };
}

function evidenceNumber(
  fields: ReadonlyMap<string, string>,
  keys: readonly string[],
): MacosEvidence<number> {
  for (const key of keys) {
    const v = fields.get(key);
    if (v === undefined) continue;
    const n = Number.parseInt(v, 10);
    if (Number.isFinite(n)) {
      return { kind: "observed", value: n };
    }
  }
  return { kind: "absent" };
}

/**
 * LWCR evidence from the **`properties` field**, not the whole print blob
 * (annex §1.1 rule 2). Scanning the blob let any path, argument or coalition
 * name carrying the substring produce a marker.
 *
 * A print with no `properties` field is `indeterminate(unrecognized-format)`,
 * not `absent`: we did not read the property list, so we have not observed the
 * absence of a mismatch marker either. `deriveWedgeVerdict` only raises
 * `lwcr-mismatch-markers` on `observed`, so an unread field cannot wedge.
 */
export function parseLwcrEvidence(raw: string): LwcrEvidence {
  const properties = parseLaunchctlPrintFields(raw).get("properties");
  if (properties === undefined) {
    return { kind: "indeterminate", cause: "unrecognized-format" };
  }
  const lower = properties.toLowerCase();
  const found: string[] = [];
  for (const marker of LWCR_MISMATCH_MARKERS) {
    if (lower.includes(marker.toLowerCase())) {
      found.push(marker);
    }
  }
  if (found.length === 0) {
    return { kind: "absent" };
  }
  return { kind: "observed", markers: found };
}

/**
 * Classify a finished `launchctl print` process result.
 * Non-zero must split absent (not-found signatures) vs indeterminate.
 */
export function classifyLaunchctlPrintResult(
  result: ProbeCommandResult,
  knownLabels: TraycerLabelIds | null,
  labelId: string | null,
): LaunchctlPrintProbe {
  if (result.spawnFailed) {
    return { kind: "indeterminate", cause: "spawn-failed" };
  }
  if (result.timedOut) {
    return { kind: "indeterminate", cause: "timeout" };
  }

  const raw = combinedOutput(result);

  if (result.exitCode !== 0) {
    if (isLaunchctlNotFoundOutput(raw)) {
      return { kind: "absent" };
    }
    if (isLaunchctlPermissionOutput(raw)) {
      return { kind: "indeterminate", cause: "permission" };
    }
    return { kind: "indeterminate", cause: "command-failed" };
  }

  const fields = parseLaunchctlPrintFields(raw);
  const ownership = classifyLabelOwnership(fields, raw, knownLabels, labelId);
  const runState = parseLaunchdRunState(raw);
  return {
    kind: "observed",
    raw,
    fields,
    ownership,
    runState,
  };
}

/**
 * Parse a complete `launchctl print-disabled` listing into label -> disabled.
 * `null` when any part of it is not understood: a label missing from the
 * listing means "enabled" only when the whole listing was read.
 */
export function parseLaunchctlDisabledServices(
  output: string,
): ReadonlyMap<string, boolean> | null {
  const body = /^disabled services\s*=\s*\{([\s\S]*)\}$/u.exec(
    output.trim(),
  )?.[1];
  if (body === undefined) return null;
  const entries = new Map<string, boolean>();
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    const entry = /^"([^"]+)"\s*=>\s*(disabled|enabled|true|false)$/u.exec(
      line.trim(),
    );
    const key = entry?.[1];
    if (entry === null || key === undefined || entries.has(key)) return null;
    entries.set(key, entry[2] === "disabled" || entry[2] === "true");
  }
  return entries;
}

/**
 * Locale-tolerant "service not found" class. Exact strings across macOS
 * 13–26 remain unknown-pending-live-probe; we match the English stems
 * used by today's CLI plus a few observed variants without inventing
 * platform-specific enums beyond this classifier.
 */
export function isLaunchctlNotFoundOutput(output: string): boolean {
  const hay = output.toLowerCase();
  return (
    hay.includes("could not find service") ||
    hay.includes("could not find specified service") ||
    hay.includes("no such process") ||
    hay.includes("service could not be found") ||
    hay.includes("unrecognized domain or target") ||
    /error\s*0x\s*44/i.test(output) // ESRCH-ish codes sometimes printed
  );
}

export function isLaunchctlPermissionOutput(output: string): boolean {
  const hay = output.toLowerCase();
  return (
    hay.includes("operation not permitted") ||
    hay.includes("permission denied") ||
    hay.includes("not privileged") ||
    hay.includes("eperm")
  );
}
