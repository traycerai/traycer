import {
  createAnswerNeedsFreshKey,
  ensureSandboxAwake,
  SANDBOX_OUT_OF_CREDITS,
  sandboxWakeRefusalMessage,
  WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
  type SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { stagedSandboxName } from "@traycer-clients/shared/sandboxes/staged-sandbox-name";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxCreateFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { formatCreditsRequired } from "@/lib/sandboxes/sandbox-pricing";
import {
  sandboxReadinessContext,
  sandboxSettingsReadiness,
} from "@/lib/sandboxes/sandbox-readiness";
import { stageProviderForShape } from "@/lib/sandboxes/sandbox-stage-model";
import {
  couldntStartLine,
  RESUMING_SANDBOX,
  RESUMING_TAKING_LONGER,
  STARTING_SANDBOX,
  STARTING_TAKING_LONGER,
  STEP_CREATING,
  stepApplyingSettings,
} from "@/lib/sandboxes/sandbox-strings";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { call, messageOf } from "../../../live/directory/rpc";
import { holdOwner, type HeldOwner } from "../connection";
import { sandboxCalls, type SandboxCalls } from "./calls";

/** The reference's cadences and limits for the same waits. */
const POLL_MS = 2_000;
const LONG_MS = 90_000;
const WAKE_MS = 120_000;
const CREATE_MS = 360_000;
const CONNECT_MS = 120_000;
/** How long it stays connected for the work it was started for to begin. */
const STARTED_MS = 600_000;
const CATALOGUE_MS = 2_000;

export type SandboxChoice = Extract<StagedSandboxTarget, { kind: "new" }>;

export interface StartProgress {
  readonly step: "creating" | "booting" | "applying";
  /** Ready to draw, as "Resuming sandbox". */
  readonly label: string;
  /** When this start began, for a running clock. */
  readonly startedAt: number;
}

export interface StartOptions {
  /** The person cancelled. A sandbox waiting for room leaves the queue. */
  readonly signal: AbortSignal;
  readonly onProgress: (progress: StartProgress) => void;
}

/** Its message is ready to show. */
export class SandboxStartError extends Error {
  constructor(
    message: string,
    readonly outcome: SandboxWakeOutcome | null,
    /** Make a new `clientRequestId` before trying again. */
    readonly needsFreshRequest: boolean,
  ) {
    super(message);
    this.name = "SandboxStartError";
  }
}

function failed(message: string): SandboxStartError {
  return new SandboxStartError(message, null, false);
}

const UNREACHABLE = "Couldn't reach Traycer. Try again in a moment.";
const GONE = "This sandbox no longer exists.";

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Names the step, and says when it takes longer than usual. */
function reporter({ onProgress, signal }: StartOptions) {
  const startedAt = Date.now();
  let shown: { step: StartProgress["step"]; label: string; slow: string } = {
    step: "creating",
    label: STEP_CREATING,
    slow: STARTING_TAKING_LONGER,
  };
  let slow = false;
  const post = () => {
    if (!signal.aborted)
      onProgress({
        step: shown.step,
        label: slow ? shown.slow : shown.label,
        startedAt,
      });
  };
  const timer = setTimeout(() => {
    slow = true;
    post();
  }, LONG_MS);
  return {
    creating: post,
    booting(resuming: boolean) {
      shown = resuming
        ? {
            step: "booting",
            label: RESUMING_SANDBOX,
            slow: RESUMING_TAKING_LONGER,
          }
        : {
            step: "booting",
            label: STARTING_SANDBOX,
            slow: STARTING_TAKING_LONGER,
          };
      post();
    },
    applying(configuration: string | null) {
      shown = {
        ...shown,
        step: "applying",
        label:
          configuration === null
            ? shown.label
            : stepApplyingSettings(configuration),
      };
      post();
    },
    stop: () => clearTimeout(timer),
  };
}
function wakeFailure(outcome: SandboxWakeOutcome): SandboxStartError {
  const say = (message: string) =>
    new SandboxStartError(message, outcome, false);
  switch (outcome.kind) {
    case "refused":
      return say(SANDBOX_OUT_OF_CREDITS);
    case "credit-gate":
      return say(
        outcome.shortfallMc === null
          ? "Not enough credits to wake this sandbox. Add credits, then try again."
          : `Not enough credits to wake this sandbox. Add ${formatCreditsRequired(outcome.shortfallMc)} credits, then try again.`,
      );
    case "wake-not-available":
      return say("This sandbox can't be woken from here yet");
    case "not-wakeable":
      return say(
        outcome.state === null
          ? GONE
          : `This sandbox can't be woken. It is ${outcome.state}.`,
      );
    case "failed":
      return say(
        sandboxWakeRefusalMessage(outcome.failureCode) ??
          "Couldn't wake this sandbox. Try again in a moment.",
      );
    case "awake":
    case "stopped":
      return say("Wake cancelled");
  }
}

async function wakeRow(
  calls: SandboxCalls,
  row: SandboxSummary,
  signal: AbortSignal,
): Promise<void> {
  let queued: string | null = null;
  const outcome = await ensureSandboxAwake({
    initial: row,
    supportsCapacityWait: true,
    onCapacityWait: (_sandboxId, operationId) => {
      queued = operationId;
    },
    wake: (sandboxId, verb, timeoutMs, waitForCapacity, request) =>
      calls.wake(sandboxId, verb, "send", timeoutMs, waitForCapacity, request),
    readFacts: async () => {
      const rows = await calls.list(signal).catch(() => undefined);
      return rows && (rows.find((item) => item.id === row.id) ?? null);
    },
    // The wake reads the signal itself once its wait is over.
    sleep: (ms) => sleep(ms, signal).catch(() => undefined),
    pollIntervalMs: POLL_MS,
    limit: {
      kind: "budget",
      signal,
      timeoutMs: Math.max(WAKE_MS, row.wakeBudgetMs ?? 0),
      now: Date.now,
      startBudget(ms) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const elapsed = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
        });
        return { elapsed, cancel: () => clearTimeout(timer) };
      },
    },
  });
  if (signal.aborted) {
    // Left in the queue, it would start and be charged for later.
    if (queued !== null)
      void calls.cancelWake(row.id, queued).catch(() => undefined);
    signal.throwIfAborted();
  }
  if (outcome.kind !== "awake") throw wakeFailure(outcome);
}

interface Place {
  readonly hostId: string;
  readonly name: string;
  /** Whose settings it takes: a team's name, "Personal", or null if unknown. */
  readonly configuration: string | null;
}

function settingsFailed({ name, configuration }: Place): SandboxStartError {
  const whose = configuration === null ? "its" : `${configuration}'s`;
  return failed(`${name} is awake, but ${whose} settings didn't apply`);
}

/** Waits until the awake sandbox takes a connection and has its settings. */
async function arrive(
  computer: ComputerClient,
  place: Place,
  signal: AbortSignal,
): Promise<ComputerClient> {
  const { hostId, name } = place;
  const directory = hostDirectory(computer);
  const deadline = Date.now() + CONNECT_MS;
  let problem = `Couldn't connect to ${name}. Try again in a moment.`;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    await directory.refresh().catch(() => undefined);
    let owner: HeldOwner | null = null;
    try {
      owner = await holdOwner(computer, hostId, STARTED_MS);
      signal.throwIfAborted();
      const status = await call(owner.remote, "environment.status", {}, signal);
      const { ready, failure } = sandboxSettingsReadiness(status);
      if (failure !== null) throw settingsFailed(place);
      if (ready) return owner.computer;
      problem = `${name} is awake, but its settings are still applying`;
    } catch (error) {
      if (error instanceof SandboxStartError) throw error;
    } finally {
      owner?.release();
    }
    await sleep(POLL_MS, signal);
  }
  throw failed(problem);
}

function configurationOf(
  computer: ComputerClient,
  hostId: string,
): string | null {
  const host = hostDirectory(computer)
    .getSnapshot()
    .hosts.find((option) => option.hostId === hostId);
  if (host?.sandbox?.ownerKind === "user") return "Personal";
  const owner = host?.item?.owner;
  return owner?.kind === "team" ? owner.name : null;
}

/** Wakes a sandbox and waits until work can start on it. */
export async function wakeSandbox(
  computer: ComputerClient,
  hostId: string,
  options: StartOptions,
): Promise<ComputerClient> {
  const { signal } = options;
  const calls = sandboxCalls(computer);
  const progress = reporter(options);
  try {
    const rows = await calls.list(signal);
    if (rows === undefined) throw failed(UNREACHABLE);
    const row = rows.find((item) => item.hostId === hostId);
    if (row === undefined) throw failed(GONE);
    if (row.state !== "awake") {
      progress.booting(row.state === "suspended" || row.state === "resuming");
      await wakeRow(calls, row, signal);
    }
    const place = {
      hostId,
      name: row.displayName,
      configuration: configurationOf(computer, hostId),
    };
    progress.applying(place.configuration);
    return await arrive(computer, place, signal);
  } finally {
    progress.stop();
  }
}

async function createBudget(
  calls: SandboxCalls,
  shape: SandboxChoice["shape"],
  environmentId: string | null,
): Promise<number> {
  const usual =
    shape.os === "windows"
      ? WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS
      : CREATE_MS;
  const answer = await Promise.race([
    calls
      .catalogue(sandboxReadinessContext(environmentId, shape))
      .catch(() => null),
    new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), CATALOGUE_MS),
    ),
  ]);
  if (answer?.kind !== "ok") return usual;
  const provider = stageProviderForShape(answer.catalogue, shape);
  return Math.max(usual, provider?.createBudgetMs ?? 0);
}

async function untilAwake(
  calls: SandboxCalls,
  sandboxId: string,
  place: Place,
  budgetMs: number,
  signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + budgetMs;
  let listed = false;
  while (Date.now() < deadline) {
    const rows = await calls.list(signal).catch(() => undefined);
    signal.throwIfAborted();
    const row = rows?.find((item) => item.id === sandboxId);
    listed ||= row !== undefined;
    // A new sandbox can be missing from the first lists.
    if (rows !== undefined && row === undefined && listed) throw failed(GONE);
    switch (row?.state) {
      case "awake":
        if (row.frozen) throw failed(SANDBOX_OUT_OF_CREDITS);
        if (row.guestConfigured === false) throw settingsFailed(place);
        return;
      case "suspended":
      case "stopped":
        return wakeRow(calls, row, signal);
      case "failed":
      case "destroying":
      case "destroyed":
        throw new SandboxStartError(
          sandboxWakeRefusalMessage(row.failureCode) ??
            couldntStartLine(place.name),
          null,
          true,
        );
    }
    await sleep(POLL_MS, signal);
  }
  throw failed(STARTING_TAKING_LONGER);
}

/** Creates the chosen sandbox and waits until work can start on it. */
export async function createSandbox(
  computer: ComputerClient,
  choice: SandboxChoice,
  /** Reused on a retry, so an answer that was lost creates no second one. */
  clientRequestId: string,
  options: StartOptions & {
    readonly taskId: string | null;
    readonly onCreated: (hostId: string) => void;
  },
): Promise<ComputerClient> {
  const { signal, taskId, onCreated } = options;
  const { configuration, shape } = choice;
  const calls = sandboxCalls(computer);
  const progress = reporter(options);
  try {
    progress.creating();
    let environmentId: string | null = null;
    if (configuration.kind === "team") {
      const answer = await calls.teamEnvironment(configuration.teamId);
      if (answer.kind !== "ok")
        throw failed("Sandboxes aren't available right now. Try again later.");
      environmentId = answer.environmentId;
    }
    const budgetMs = await createBudget(calls, shape, environmentId);
    signal.throwIfAborted();
    const name = stagedSandboxName(choice.name);
    const answer = await calls
      .create(
        stagedSandboxCreateRequest(
          shape,
          name,
          environmentId,
          taskId,
          clientRequestId,
        ),
      )
      .catch((error: unknown) => ({
        kind: "network-error" as const,
        detail: messageOf(error),
      }));
    if (answer.kind !== "ok")
      throw new SandboxStartError(
        sandboxCreateFailureMessage(
          answer,
          configuration.kind === "team" ? configuration.teamName : null,
        ),
        null,
        createAnswerNeedsFreshKey(answer),
      );
    const { sandboxId, hostId } = answer.accepted;
    onCreated(hostId);
    signal.throwIfAborted();
    progress.booting(false);
    const place = {
      hostId,
      name,
      configuration:
        configuration.kind === "team" ? configuration.teamName : "Personal",
    };
    await untilAwake(calls, sandboxId, place, budgetMs, signal);
    progress.applying(place.configuration);
    return await arrive(computer, place, signal);
  } finally {
    progress.stop();
  }
}
