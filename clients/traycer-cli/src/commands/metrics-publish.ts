import { z } from "zod";
import {
  FACTORY_CUSTOM_OBSERVATIONS_MAX,
  hostFactoryMetricsPublishRequestSchema,
  hostFactoryMetricsPublishResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/custom-metrics";
import {
  callHostRpcWithDispatch,
  parseUserInput,
  PLAIN_DISPATCH,
  toAgentCliError,
  type HostRpcDispatch,
} from "../internal/host-rpc";
import { parseCanonicalHostResponse } from "../internal/canonical-host-response";
import { readEpicId, resolveShellEpicId } from "../internal/agent-context";
import {
  PROCESS_AGENT_ENVIRONMENT,
  readAgentCommandCredential,
} from "../internal/agent-session-capability";
import { cliError, CLI_ERROR_CODES, type CliError } from "../runner/errors";
import type { CommandFn } from "../runner/runner";

/**
 * A host that predates custom metrics refuses this before anything is sent,
 * which the CLI reports as "update the host".
 */
const PUBLISH_DISPATCH: HostRpcDispatch = {
  ...PLAIN_DISPATCH,
  requiredHostMethodVersion: {
    method: "host.factory.metrics.publish",
    version: { major: 1, minor: 0 },
  },
};

/** Far more than 100 observations take; bounds what a pipe can make the CLI hold. */
const STDIN_MAX_BYTES = 1024 * 1024;

/**
 * Bounds a pipe that is opened and never closed, so a Monitor script fails
 * instead of hanging. Long enough for a slow producer such as `curl | jq`.
 */
const STDIN_READ_TIMEOUT_MS = 60_000;

/** One observation as its flags were typed. */
export interface MetricsPublishFlags {
  readonly metric: string;
  readonly metricVersion: string;
  readonly key: string;
  readonly value: string;
  readonly denominator: string | null;
  readonly labels: readonly string[];
  readonly occurredAt: string;
}

export type MetricsPublishInput =
  | { readonly kind: "flags"; readonly flags: MetricsPublishFlags }
  | { readonly kind: "stdin"; readonly readStdin: () => Promise<string> };

/**
 * `traycer metrics publish` - record observations of the Task's or Factory's
 * custom metrics (`host.factory.metrics.publish`), from flags (one) or from
 * JSON on stdin (up to 100), as the person signed in on this computer. The
 * batch is recorded whole or refused whole. A key already recorded with the
 * same observation counts once, so a Monitor script can publish it again; the
 * time is part of the observation, so it is always given, never "now".
 */
export function buildMetricsPublishCommand(opts: {
  readonly input: MetricsPublishInput;
}): CommandFn {
  return async () => {
    refuseInAgentSession();
    const epicId = resolveShellEpicId();
    const observations =
      opts.input.kind === "flags"
        ? [observationFromFlags(opts.input.flags)]
        : observationsFromJson(await opts.input.readStdin());
    if (observations.length === 0) {
      throw invalid("metrics publish: the input has no observations.");
    }
    if (observations.length > FACTORY_CUSTOM_OBSERVATIONS_MAX) {
      throw invalid(
        `metrics publish: at most ${FACTORY_CUSTOM_OBSERVATIONS_MAX} observations per call; split the input.`,
      );
    }
    const request = parseUserInput(hostFactoryMetricsPublishRequestSchema, {
      epicId,
      observations,
    });
    const result = await toAgentCliError(
      callHostRpcWithDispatch(
        "host.factory.metrics.publish",
        request,
        PUBLISH_DISPATCH,
      ),
    );
    const { outcomes } = parseCanonicalHostResponse(
      "host.factory.metrics.publish",
      hostFactoryMetricsPublishResponseSchema,
      result,
    );
    const applied = outcomes.filter((outcome) => outcome === "applied").length;
    const replayed = outcomes.filter(
      (outcome) => outcome === "replayed",
    ).length;
    const published = `Published ${applied} ${applied === 1 ? "observation" : "observations"}`;
    return {
      data: { applied, replayed, outcomes },
      human:
        replayed === 0
          ? `${published}.`
          : `${published}; ${replayed} already recorded under the same key, counted once.`,
      exitCode: 0,
    };
  };
}

/**
 * Publishing is the person's: the host refuses an agent's session for it, and
 * an agent shell must not reach for the stored sign-in instead. An agent
 * publishes with its tool.
 */
function refuseInAgentSession(): void {
  if (
    readEpicId(null) === null &&
    readAgentCommandCredential(PROCESS_AGENT_ENVIRONMENT).kind ===
      "outside-agent-session"
  )
    return;
  throw invalid(
    "traycer: metrics publish runs as the person signed in on this computer, from a shell or Monitor script, and this is an agent session (TRAYCER_AGENT_ID, TRAYCER_EPIC_ID or TRAYCER_AGENT_SESSION_CAPABILITY is set). An agent publishes with its traycer_custom_metrics tool.",
  );
}

/**
 * Reads the JSON `--stdin` names: refuses a terminal, so a missing pipe fails
 * at once, and bounds the size and the wait.
 */
export async function readMetricsPublishStdin(): Promise<string> {
  if (process.stdin.isTTY === true) {
    throw invalid(
      "metrics publish: --stdin needs the observations piped on stdin.",
    );
  }
  const read = (async (): Promise<string> => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > STDIN_MAX_BYTES) {
        throw invalid(
          `metrics publish: stdin is larger than ${STDIN_MAX_BYTES} bytes.`,
        );
      }
      chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  })();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        invalid(
          `metrics publish: stdin was still open after ${STDIN_READ_TIMEOUT_MS / 1000}s; close it after writing the observations.`,
        ),
      );
    }, STDIN_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([read, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function observationFromFlags(
  flags: MetricsPublishFlags,
): Record<string, unknown> {
  return {
    name: flags.metric,
    version: versionFlag(flags.metricVersion),
    key: flags.key,
    value: numberFlag("--value", flags.value),
    denominator:
      flags.denominator === null
        ? null
        : numberFlag("--denominator", flags.denominator),
    labels: flags.labels.map(labelFlag),
    occurredAt: occurredAtOf(flags.occurredAt, "--occurred-at"),
  };
}

/**
 * One observation, an array of them, or `{ "observations": [...] }`. Each
 * takes the protocol's fields; `denominator` and `labels` may be left out
 * (null, none), `labels` may also be a `{ "key": "value" }` object, and
 * `occurredAt` may be an ISO 8601 time. Anything else is the schema's to
 * refuse, including a missing `occurredAt`.
 */
function observationsFromJson(text: string): readonly unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid("metrics publish: stdin is not valid JSON.");
  }
  return entriesOf(parsed).map((entry, index) =>
    observationFromJson(entry, `observation ${index + 1}`),
  );
}

function entriesOf(parsed: unknown): readonly unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "observations" in parsed
  ) {
    const { observations, ...rest } = parsed;
    if (!Array.isArray(observations) || Object.keys(rest).length > 0) {
      throw invalid(
        'metrics publish: a wrapper object takes only an "observations" array.',
      );
    }
    return observations;
  }
  return [parsed];
}

function observationFromJson(
  entry: unknown,
  where: string,
): Record<string, unknown> {
  const object = z.record(z.string(), z.unknown()).safeParse(entry);
  if (!object.success) {
    throw invalid(`metrics publish: ${where} is not an object.`);
  }
  const { denominator, labels, occurredAt, ...rest } = object.data;
  return {
    ...rest,
    denominator: denominator === undefined ? null : denominator,
    labels: labels === undefined ? [] : labelsOf(labels),
    occurredAt:
      typeof occurredAt === "string"
        ? occurredAtOf(occurredAt, `${where} occurredAt`)
        : occurredAt,
  };
}

function labelsOf(labels: unknown): unknown {
  if (typeof labels !== "object" || labels === null || Array.isArray(labels))
    return labels;
  return Object.entries(labels).map(([key, value]) => ({ key, value }));
}

function versionFlag(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw invalid(
      `metrics publish: --metric-version must be a whole number, not '${raw}'.`,
    );
  }
  return Number(raw);
}

function numberFlag(flag: string, raw: string): number {
  const value = raw.trim().length === 0 ? Number.NaN : Number(raw);
  if (!Number.isFinite(value)) {
    throw invalid(`metrics publish: ${flag} must be a number, not '${raw}'.`);
  }
  return value;
}

/** `key=value`, split at the first `=`, so a value may contain one. */
function labelFlag(raw: string): { key: string; value: string } {
  const separator = raw.indexOf("=");
  if (separator <= 0 || separator === raw.length - 1) {
    throw invalid(`metrics publish: --label takes key=value, not '${raw}'.`);
  }
  return { key: raw.slice(0, separator), value: raw.slice(separator + 1) };
}

function epochMillis(raw: string): number {
  return /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
}

/** Epoch milliseconds, or an ISO 8601 time. */
function occurredAtOf(raw: string, where: string): number {
  const timestamp = z.iso.datetime({ offset: true }).safeParse(raw);
  const ms = timestamp.success ? Date.parse(timestamp.data) : epochMillis(raw);
  if (!Number.isSafeInteger(ms) || ms < 0) {
    throw invalid(
      `metrics publish: ${where} must be epoch milliseconds or an ISO 8601 time, not '${raw}'.`,
    );
  }
  return ms;
}

function invalid(message: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    message,
    details: null,
    exitCode: 1,
  });
}
