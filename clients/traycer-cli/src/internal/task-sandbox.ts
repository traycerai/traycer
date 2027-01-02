import { setTimeout as delay } from "node:timers/promises";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  modelMatchIsCovered,
  resolveModelBySlug,
} from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import { EnvironmentTransportError } from "@traycer-clients/shared/environment/environment-cloud";
import { readConfigurationItemKind } from "@traycer-clients/shared/environment/configuration-settings";
import {
  createAnswerNeedsFreshKey,
  createSandboxViaHttp,
  ensureSandboxAwake,
  sandboxWakeRefusalMessage,
  sandboxCapacityWait,
  fetchSandboxCatalogueViaHttp,
  fetchTraycerModelsViaHttp,
  isSandboxAsleep,
  isSandboxTerminalState,
  listSandboxesViaHttpWithSignal,
  runSandboxVerbViaHttpWithSignal,
  SANDBOX_ID_PATTERN,
  SANDBOX_WAKE_TIMEOUT_DETAIL,
  type SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { fetchTeamEnvironmentViaHttp } from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  SANDBOX_DEFAULTS_KIND,
  sandboxDefaultsOf,
} from "@traycer-clients/shared/sandboxes/sandbox-defaults";
import {
  configurationStageShape,
  stagePrice,
  stageShapeDefaults,
} from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import {
  formatCredits,
  formatMemory,
} from "@traycer-clients/shared/sandboxes/sandbox-pricing";
import { stagedSandboxName } from "@traycer-clients/shared/sandboxes/staged-sandbox-name";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import { config } from "../config";
import {
  CliError,
  cliError,
  CLI_ERROR_CODES,
  CommandCancelled,
  type CancelSignal,
} from "../runner/errors";
import { reportBoundedWait } from "../runner/bounded-wait-progress";
import type { CommandContext } from "../runner/runner";
import type { Output } from "../runner/output";
import { flushStdio, writeStderr } from "../runner/std-write";
import type { TaskSandboxPlan } from "../store/task-create-keys";
import { readEpicId } from "./agent-context";
import {
  PROCESS_AGENT_ENVIRONMENT,
  readAgentCommandCredential,
} from "./agent-session-capability";
import { cliIapProxyToken } from "./iap-proxy-token";
import {
  checkedTaskBearer,
  signInChanged,
  unreachableTaskHost,
  waitForTaskHost,
  type TaskCloud,
  type TaskHost,
} from "./task-placement";

const WAKE_POLL_INTERVAL_MS = 2_000;
const CANCEL_SIGNALS: readonly CancelSignal[] = ["SIGINT", "SIGTERM", "SIGHUP"];

interface SandboxRunSelection {
  readonly harnessId: string;
  readonly model: string | null;
}

export async function planTaskSandbox(
  cloud: TaskCloud,
  teamSlug: string | null,
  selection: SandboxRunSelection,
  output: Output,
): Promise<TaskSandboxPlan> {
  const team = cloud.user.teamSubscriptions.find(
    (subscription) => subscription.team.slug === teamSlug,
  );
  if (teamSlug !== null && team === undefined) {
    throw cliError({
      code: CLI_ERROR_CODES.NOT_FOUND,
      message:
        "traycer: choose a team you belong to with `--sandbox --team <slug>`.",
      details: null,
      exitCode: 1,
    });
  }
  const proxy = await cliIapProxyToken();
  const initialBearer = await checkedTaskBearer(cloud);
  const bearer =
    team === undefined ? initialBearer : await checkedTaskBearer(cloud);
  const [catalogueResult, environmentResult] = await Promise.allSettled([
    cloud.sendTask({
      signal: null,
      bearer,
      send: (token) =>
        fetchSandboxCatalogueViaHttp(config.serverBaseUrl, token, proxy, null),
      isUnauthorized: isUnauthorized401,
    }),
    team === undefined
      ? null
      : cloud.sendTask({
          signal: null,
          bearer,
          send: (token) =>
            fetchTeamEnvironmentViaHttp(
              cloud.authnBaseUrl,
              token,
              team.team.id,
            ),
          isUnauthorized: isUnauthorized401,
        }),
  ]);
  for (const result of [catalogueResult, environmentResult]) {
    if (
      result.status === "rejected" &&
      result.reason instanceof CliError &&
      result.reason.code === CLI_ERROR_CODES.AUTH_REJECTED
    )
      throw result.reason;
  }
  if (catalogueResult.status === "rejected") throw catalogueResult.reason;
  if (environmentResult.status === "rejected") throw environmentResult.reason;
  const catalogue = catalogueResult.value;
  const environment = environmentResult.value;
  if (environment !== null && environment.kind !== "ok") {
    throw sandboxError(
      "couldn't read your team's sandbox settings. Try again.",
    );
  }
  if (catalogue.kind !== "ok") {
    throw sandboxError("couldn't read sandbox sizes and prices. Try again.");
  }
  await checkTraycerSandboxModel(cloud, selection);
  const environmentId = environment?.environmentId ?? null;
  const defaultsEnvironment = environmentId ?? cloud.user.environments.personal;
  await checkedTaskBearer(cloud);
  // Desktop uses the catalogue defaults when saved defaults cannot be read.
  let defaultsUnread = false;
  const defaults =
    defaultsEnvironment === null
      ? null
      : await readConfigurationItemKind(
          cloud.environment,
          defaultsEnvironment,
          SANDBOX_DEFAULTS_KIND,
          [],
          null,
        )
          .then(({ items }) => sandboxDefaultsOf(items).defaults)
          .catch((error: unknown) => {
            const failure =
              error instanceof EnvironmentTransportError
                ? error.originalError
                : error;
            if (
              failure instanceof CliError &&
              failure.code === CLI_ERROR_CODES.AUTH_REJECTED
            )
              throw failure;
            defaultsUnread = true;
            return null;
          });
  const shape = configurationStageShape(catalogue.catalogue, defaults);
  if (shape === null)
    throw sandboxError("sandboxes aren't available right now.");
  const price = stagePrice(catalogue.catalogue, shape);
  const size = stageShapeDefaults(catalogue.catalogue, shape);
  if (price === null || size === null) {
    throw sandboxError(
      "couldn't price your sandbox's default size. Try again.",
    );
  }
  // The size and its price are the next line a person sees.
  if (defaultsUnread) {
    output.humanRequired(
      "Couldn't read your saved sandbox size. Using the standard size.",
    );
  }
  const hourly =
    price.offer === null
      ? `${price.exact ? "" : "from "}${formatCredits(price.awakeMcPerHour)}`
      : `${formatCredits(price.offer.startAwakeMc)}–${formatCredits(price.offer.ceilingAwakeMc)}`;
  return {
    name: stagedSandboxName(""),
    quote: `${shape.os === "linux" ? "Linux" : "Windows"}, ${size.cpus} vCPU, ${formatMemory(size.memoryMb)} memory, ${formatMemory(size.diskMb)} disk · ${hourly} credits/hour`,
    shape,
    environmentId,
    teamId: team?.team.id ?? null,
  };
}

async function checkTraycerSandboxModel(
  cloud: TaskCloud,
  selection: SandboxRunSelection,
): Promise<void> {
  if (selection.harnessId !== "traycer" || selection.model === null) return;
  const models = await cloud.sendTask({
    signal: null,
    bearer: null,
    send: async (token) =>
      fetchTraycerModelsViaHttp(
        config.serverBaseUrl,
        token,
        await cliIapProxyToken(),
      ),
    isUnauthorized: isUnauthorized401,
  });
  if (models.kind !== "ok") {
    throw sandboxError(
      "couldn't check which models this sandbox offers. Try again.",
    );
  }
  if (
    !modelMatchIsCovered(resolveModelBySlug(models.models, selection.model))
  ) {
    throw sandboxError(
      "the selected model isn't offered on sandboxes. Choose a different --model.",
    );
  }
}

export async function createTaskSandbox(
  cloud: TaskCloud,
  plan: TaskSandboxPlan,
  taskId: string,
  ctx: CommandContext,
): Promise<SandboxSummary> {
  // The task id names the task this sandbox is created for, as the app's
  // first send does, and is also the request's retry key: a rerun of the same
  // create sends the same id for both.
  const request = stagedSandboxCreateRequest(
    plan.shape,
    plan.name,
    plan.environmentId,
    taskId,
    taskId,
    plan.account,
  );
  const proxy = await cliIapProxyToken();
  const message = `${plan.name} · ${plan.quote}`;
  if (ctx.runtime.json && ctx.runtime.noProgress) {
    writeStderr(`${message}\n`);
  } else if (ctx.runtime.json) {
    ctx.progress({
      stage: "sandbox-price",
      message,
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
  } else {
    ctx.output.humanRequired(message);
  }
  await flushStdio();
  const answer = await cloud.sendTask({
    signal: null,
    bearer: null,
    send: (token) =>
      createSandboxViaHttp(config.serverBaseUrl, token, proxy, request),
    isUnauthorized: isUnauthorized401,
  });
  switch (answer.kind) {
    case "ok": {
      const sandbox = answer.accepted.sandbox;
      if (isSandboxTerminalState(sandbox.state)) {
        throw terminalSandboxError(sandbox);
      }
      return sandbox;
    }
    case "network-error":
      throw cliError({
        code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
        message:
          "traycer: couldn't confirm the sandbox was created. Run the same command to check again.",
        details: null,
        exitCode: 1,
      });
    case "unauthorized":
      throw sandboxError(
        "couldn't create the sandbox with this sign-in. Sign in and retry.",
      );
    case "refused": {
      const message = `couldn't create the sandbox (${answer.failureCode ?? answer.code}).`;
      if (createAnswerNeedsFreshKey(answer)) {
        throw new TaskSandboxNeedsFreshKeyError(message);
      }
      if (answer.createdSandbox !== undefined) {
        throw new TaskSandboxCreatedRefusal(
          message,
          answer.createdSandbox.hostId,
        );
      }
      throw sandboxError(message);
    }
  }
}

export async function readTaskSandboxes(
  cloud: TaskCloud,
  signal: AbortSignal | null,
): Promise<readonly SandboxSummary[] | undefined> {
  const proxy = await cliIapProxyToken();
  signal?.throwIfAborted();
  const result = await cloud.sendTask({
    signal,
    bearer: null,
    send: (token) =>
      listSandboxesViaHttpWithSignal(
        config.serverBaseUrl,
        token,
        proxy,
        signal,
        "cli-task:user-action",
      ),
    isUnauthorized: isUnauthorized401,
  });
  signal?.throwIfAborted();
  if (
    result.kind === "unauthorized" ||
    (result.kind === "refused" && result.status === 403)
  )
    throw signInChanged();
  if (result.kind !== "ok") return undefined;
  // A sign-in change during the request must not expose the old account's waits.
  await checkedTaskBearer(cloud);
  signal?.throwIfAborted();
  return result.response.sandboxes;
}

/** Only a shell that can also run cancel-wake may request a durable wait. */
export function canCancelSandboxWake(): boolean {
  return (
    readEpicId(null) === null &&
    readAgentCommandCredential(PROCESS_AGENT_ENVIRONMENT).kind ===
      "outside-agent-session"
  );
}

export function cancelWakeInstruction(
  sandboxId: string,
  operationId: string,
): string {
  return `traycer sandbox cancel-wake ${sandboxId} ${operationId}`;
}

export async function readyTaskSandbox(
  cloud: TaskCloud,
  target: string | TaskHost,
  accepted: SandboxSummary | null,
  selection: SandboxRunSelection | null,
): Promise<TaskHost> {
  // A newly created sandbox has only its id until it first registers.
  const hostId = typeof target === "string" ? target : target.row.hostId;
  const requireTarget = () => {
    if (typeof target !== "string" && target.status() !== "current")
      throw unreachableTaskHost();
  };
  requireTarget();
  const read = async (signal: AbortSignal | null) => {
    const rows = await readTaskSandboxes(cloud, signal);
    return rows === undefined
      ? undefined
      : (rows.find((row) => row.hostId === hostId) ?? null);
  };
  const initial = accepted ?? (await read(null));
  if (initial?.hostId !== hostId) throw unreachableTaskHost();
  if (selection !== null && !initial.frozen && isSandboxAsleep(initial.state)) {
    await checkTraycerSandboxModel(cloud, selection);
  }
  let last = initial;
  let setupReported = initial.guestConfigured !== null;
  let lastState = initial.state;
  let reported: SandboxSummary["state"] | null = null;
  const reportWaiting = (row: SandboxSummary): void => {
    if (sandboxCapacityWait(row) !== null) {
      reported = null;
      return;
    }
    const { state, frozen } = row;
    if (
      state === reported ||
      state === "awake" ||
      frozen ||
      isSandboxTerminalState(state)
    )
      return;
    reported = state;
    reportBoundedWait(`waiting for the sandbox to be ready (${state})`);
  };
  const canCancel = canCancelSandboxWake();
  const waiting = new AbortController();
  const stoppedBy: { signal: CancelSignal | null } = { signal: null };
  const listeners = CANCEL_SIGNALS.map((signal) => {
    const onSignal = (): void => {
      stoppedBy.signal = signal;
      waiting.abort();
    };
    process.on(signal, onSignal);
    return () => process.off(signal, onSignal);
  });
  let answer: SandboxWakeOutcome;
  try {
    reportWaiting(initial);
    answer = await ensureSandboxAwake({
      initial,
      supportsCapacityWait: canCancel,
      onCapacityWait: (sandboxId, operationId) => {
        if (!SANDBOX_ID_PATTERN.test(sandboxId)) return;
        reportBoundedWait(
          `Waiting for room. To cancel, run ${cancelWakeInstruction(sandboxId, operationId)}`,
        );
      },
      wake: async (sandboxId, verb, timeoutMs, waitForCapacity, signal) => {
        // The POST's own cutoff, not the whole wait's: a resend after a
        // bearer refresh must not go out once the observer stopped waiting
        // for this request.
        const proxy = await cliIapProxyToken();
        signal.throwIfAborted();
        const result = await cloud.sendTask({
          signal,
          bearer: null,
          send: (token) => {
            requireTarget();
            return runSandboxVerbViaHttpWithSignal(
              config.serverBaseUrl,
              token,
              proxy,
              sandboxId,
              verb,
              "send",
              timeoutMs,
              signal,
              waitForCapacity,
            );
          },
          isUnauthorized: isUnauthorized401,
        });
        if (result.kind === "unauthorized") throw signInChanged();
        signal.throwIfAborted();
        await checkedTaskBearer(cloud);
        signal.throwIfAborted();
        // The reply can inform Ctrl-C before the first poll. Only a row read
        // from the list or answered awake can end the wait.
        if (result.kind === "ok" && result.state !== null)
          lastState = result.state;
        return result;
      },
      onAnsweredAwake: async (row) => {
        // The list may have shown a later row while the answer was under way.
        if (row.lastTransitionAt >= last.lastTransitionAt) last = row;
        setupReported ||= row.guestConfigured !== null;
      },
      readFacts: async () => {
        const row = await read(waiting.signal).catch((error: unknown) => {
          if (
            error instanceof CliError &&
            error.code === CLI_ERROR_CODES.AUTH_NETWORK
          )
            return undefined;
          throw error;
        });
        if (row === null || row === undefined) return row;
        if (row.id !== initial.id) return null;
        if (row.lastTransitionAt < last.lastTransitionAt) return undefined;
        if (
          row.lastTransitionAt > last.lastTransitionAt ||
          row.state !== last.state
        )
          lastState = row.state;
        last = row;
        setupReported ||= row.guestConfigured !== null;
        reportWaiting(last);
        return last;
      },
      // The wake can end during a pause, on its request's own answer. A timer
      // left behind would keep the process open for the rest of the pause.
      sleep: (ms) =>
        delay(ms, undefined, { signal: waiting.signal }).catch(() => undefined),
      pollIntervalMs: WAKE_POLL_INTERVAL_MS,
      limit: { kind: "until-stopped", signal: waiting.signal },
    });
  } finally {
    // Observation may finish from a list update before the POST answers.
    waiting.abort();
    for (const remove of listeners) remove();
  }
  // Another wake may already have brought this same sandbox online.
  if (
    answer.kind === "failed" &&
    answer.detail === "another operation replaced the sandbox wake"
  ) {
    const row = await read(null);
    if (
      row?.id === initial.id &&
      row.lastTransitionAt >= last.lastTransitionAt &&
      row.state === "awake" &&
      !row.frozen
    ) {
      last = row;
      setupReported ||= row.guestConfigured !== null;
      answer = { kind: "awake" };
    }
  }
  switch (answer.kind) {
    case "awake": {
      const host = await waitForTaskHost(cloud, hostId);
      const row = await read(null);
      if (row?.id !== initial.id) throw unreachableTaskHost();
      if (row.lastTransitionAt < last.lastTransitionAt)
        throw unreachableTaskHost();
      if (isSandboxTerminalState(row.state)) throw terminalSandboxError(row);
      if (row.frozen || row.state !== "awake") throw unreachableTaskHost();
      if (setupReported && row.guestConfigured === null)
        throw unreachableTaskHost();
      if (row.guestConfigured === false) {
        throw sandboxError(
          "sandbox setup didn't finish. Check the sandbox in Traycer, then retry.",
        );
      }
      // The first PQ key can complete the same registration during the wait.
      // Only the fresh admission can be used to connect.
      if (typeof target !== "string" && target.status() === "stale")
        throw unreachableTaskHost();
      if (host.status() !== "current") throw unreachableTaskHost();
      return host;
    }
    case "stopped":
      if (answer.detail === SANDBOX_CAPACITY_WAIT_CANCELLED) {
        throw sandboxError("the wait for room was cancelled.");
      }
      writeStderr(`${stoppedWaitingLine(last.displayName, lastState)}\n`);
      throw new CommandCancelled(stoppedBy.signal ?? "SIGINT");
    case "refused":
      throw sandboxError(answer.message);
    case "credit-gate":
      throw sandboxError("there aren't enough credits to wake the sandbox.");
    case "not-wakeable":
      if (isSandboxTerminalState(answer.state)) {
        throw terminalSandboxError(last);
      }
      throw unreachableTaskHost();
    case "failed":
      if (answer.detail === SANDBOX_WAKE_TIMEOUT_DETAIL) {
        throw sandboxError(
          canCancel
            ? "stopped waiting for the sandbox. Check queued starts and resumes with `traycer sandbox waits`."
            : "stopped waiting for the sandbox.",
        );
      }
      throw sandboxError(
        sandboxWakeRefusalMessage(
          answer.failureCode,
          answer.filesStillSaving === true,
        ) ??
          (answer.failureCode === undefined
            ? "couldn't wake the sandbox."
            : `couldn't wake the sandbox (${answer.failureCode}).`),
      );
    case "wake-not-available":
      throw sandboxError("couldn't wake the sandbox.");
  }
}

function terminalSandboxError(
  sandbox: SandboxSummary,
): TaskSandboxNeedsFreshKeyError {
  return new TaskSandboxNeedsFreshKeyError(
    sandbox.failureCode === null
      ? "the sandbox is no longer available."
      : `the sandbox failed (${sandbox.failureCode}).`,
  );
}

function stoppedWaitingLine(
  displayName: string,
  state: SandboxSummary["state"],
): string {
  const name = displayName.replace(/[\r\n\u2028\u2029]+/g, " ");
  switch (state) {
    case "creating":
      return `Stopped waiting. ${name} is still being created.`;
    case "starting":
      return `Stopped waiting. ${name} is still starting.`;
    case "resuming":
      return `Stopped waiting. ${name} is still resuming.`;
    case "suspending":
      return `Stopped waiting. ${name} is still suspending.`;
    case "stopping":
      return `Stopped waiting. ${name} is still stopping.`;
    case "awake":
      return `Stopped waiting. ${name} is ready.`;
    case "suspended":
      return `Stopped waiting. ${name} is suspended.`;
    case "stopped":
    case "released":
      return `Stopped waiting. ${name} is stopped.`;
    case "destroying":
    case "destroyed":
      return `Stopped waiting. ${name} is being deleted.`;
    case "failed":
      return `Stopped waiting. ${name} failed.`;
  }
}

/** A recoverable create refusal identified the sandbox already purchased. */
export class TaskSandboxCreatedRefusal extends CliError {
  constructor(
    message: string,
    readonly hostId: string,
  ) {
    super({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: `traycer: ${message}`,
      details: null,
      exitCode: 1,
    });
  }
}

/** The retained sandbox request can never produce a usable sandbox. */
export class TaskSandboxNeedsFreshKeyError extends CliError {
  constructor(message: string) {
    super({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: `traycer: ${message}`,
      details: null,
      exitCode: 1,
    });
  }
}

export function isUnauthorized401(answer: {
  readonly kind: string;
  readonly status?: number;
}): boolean {
  return answer.kind === "unauthorized" && answer.status === 401;
}

function sandboxError(message: string) {
  return cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message: `traycer: ${message}`,
    details: null,
    exitCode: 1,
  });
}
