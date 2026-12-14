import { setTimeout as delay } from "node:timers/promises";
import { sandboxAsReported } from "@traycer-clients/shared/sandboxes/sandbox-as-reported";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  modelMatchIsCovered,
  resolveModelBySlug,
} from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { EnvironmentTransportError } from "@traycer-clients/shared/environment/environment-cloud";
import { readConfigurationItemsSettled } from "@traycer-clients/shared/environment/configuration-settings";
import {
  createAnswerNeedsFreshKey,
  createSandboxViaHttp,
  ensureSandboxAwake,
  sandboxWakeCapacityRefusalMessage,
  SANDBOX_WAKE_TIMEOUT_DETAIL,
  WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS,
  fetchSandboxCatalogueViaHttp,
  fetchTraycerModelsViaHttp,
  isSandboxAsleep,
  isSandboxTerminalState,
  listSandboxesViaHttpWithSignal,
  runSandboxVerbViaHttpWithSignal,
  type SandboxWakeBudget,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { fetchTeamEnvironmentViaHttp } from "@traycer-clients/shared/host-client/sandbox-secrets";
import { sandboxDefaultsOf } from "@traycer-clients/shared/sandboxes/sandbox-defaults";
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
import { CliError, cliError, CLI_ERROR_CODES } from "../runner/errors";
import type { CommandContext } from "../runner/runner";
import { flushStdio, writeStderr } from "../runner/std-write";
import type { TaskSandboxPlan } from "../store/task-create-keys";
import { cliIapProxyToken } from "./iap-proxy-token";
import {
  checkedTaskBearer,
  unreachableTaskHost,
  readTaskHosts,
  signInChanged,
  waitForTaskHost,
  type TaskCloud,
} from "./task-placement";

const WAKE_TIMEOUT_MS = 120_000;
const CREATE_READY_TIMEOUT_MS = 360_000;
const WAKE_POLL_INTERVAL_MS = 2_000;

interface SandboxRunSelection {
  readonly harnessId: string;
  readonly model: string | null;
}

export async function planTaskSandbox(
  cloud: TaskCloud,
  teamSlug: string | null,
  selection: SandboxRunSelection,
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
  await checkTraycerSandboxModel(cloud, proxy, selection);
  const environmentId = environment?.environmentId ?? null;
  const defaultsEnvironment = environmentId ?? cloud.user.environments.personal;
  await checkedTaskBearer(cloud);
  // Desktop uses the catalogue defaults when saved defaults cannot be read.
  const defaults =
    defaultsEnvironment === null
      ? null
      : await readConfigurationItemsSettled(
          cloud.environment,
          defaultsEnvironment,
        )
          .then(({ items }) => sandboxDefaultsOf(items).defaults)
          .catch((error: unknown) => {
            const failures =
              error instanceof AggregateError ? error.errors : [error];
            const rejected = failures
              .map((failure: unknown) =>
                failure instanceof EnvironmentTransportError
                  ? failure.originalError
                  : failure,
              )
              .find(
                (failure: unknown) =>
                  failure instanceof CliError &&
                  failure.code === CLI_ERROR_CODES.AUTH_REJECTED,
              );
            if (rejected !== undefined) throw rejected;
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
  proxy: string | null,
  selection: SandboxRunSelection,
): Promise<void> {
  if (selection.harnessId !== "traycer" || selection.model === null) return;
  const models = await cloud.sendTask({
    signal: null,
    bearer: null,
    send: (token) =>
      fetchTraycerModelsViaHttp(config.serverBaseUrl, token, proxy),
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
        throw new TaskSandboxNeedsFreshKeyError(
          "the sandbox is no longer available.",
        );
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
      const message = `couldn't create the sandbox (${answer.code}).`;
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

export async function readyTaskSandbox(
  cloud: TaskCloud,
  hostId: string,
  accepted: SandboxSummary | null,
  selection: SandboxRunSelection | null,
): Promise<HostListItem> {
  const proxy = await cliIapProxyToken();
  const wakeLifetime = new AbortController();
  const read = async (signal: AbortSignal | null, sandboxId: string | null) => {
    if (isAborted(signal)) return undefined;
    const result = await cloud.sendTask({
      signal,
      bearer: null,
      send: (token) =>
        listSandboxesViaHttpWithSignal(
          config.serverBaseUrl,
          token,
          proxy,
          signal,
        ),
      isUnauthorized: isUnauthorized401,
    });
    if (result.kind === "unauthorized") throw signInChanged();
    return result.kind === "ok"
      ? (result.response.sandboxes.find(
          (sandbox) =>
            sandbox.hostId === hostId &&
            (sandboxId === null || sandbox.id === sandboxId),
        ) ?? null)
      : undefined;
  };
  const initial = accepted ?? (await read(null, null));
  if (initial === null || initial === undefined) throw unreachableTaskHost();
  if (selection !== null && !initial.frozen && isSandboxAsleep(initial.state)) {
    await checkTraycerSandboxModel(cloud, proxy, selection);
  }
  let last = initial;
  const createReadyTimeoutMs =
    initial.os === "windows"
      ? WINDOWS_SANDBOX_CREATE_READY_TIMEOUT_MS
      : CREATE_READY_TIMEOUT_MS;
  const answer = await ensureSandboxAwake({
    initial: {
      sandboxId: initial.id,
      state: initial.state,
      frozen: initial.frozen,
    },
    wake: async (sandboxId, verb, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      return cloud.sendTask({
        signal: wakeLifetime.signal,
        bearer: null,
        send: (token) => {
          const remaining = deadline - Date.now();
          if (remaining <= 0 || wakeLifetime.signal.aborted)
            return Promise.resolve({
              kind: "network-error",
              detail: SANDBOX_WAKE_TIMEOUT_DETAIL,
            });
          return runSandboxVerbViaHttpWithSignal(
            config.serverBaseUrl,
            token,
            proxy,
            sandboxId,
            verb,
            "send",
            remaining,
            wakeLifetime.signal,
          );
        },
        isUnauthorized: isUnauthorized401,
      });
    },
    readFacts: async () => {
      const row = await read(wakeLifetime.signal, initial.id);
      if (row === null) return null;
      if (row !== undefined) last = row;
      return { sandboxId: last.id, state: last.state, frozen: last.frozen };
    },
    sleep: delay,
    now: Date.now,
    pollIntervalMs: WAKE_POLL_INTERVAL_MS,
    timeoutMs: Math.max(
      initial.state === "creating" ? createReadyTimeoutMs : WAKE_TIMEOUT_MS,
      initial.wakeBudgetMs ?? 0,
    ),
    startBudget: (ms) => startWakeBudget(ms, wakeLifetime),
  });
  switch (answer.kind) {
    case "awake":
      return waitForConfiguredHost(cloud, hostId, last, () =>
        read(null, initial.id),
      );
    case "refused":
      throw sandboxError(answer.message);
    case "credit-gate":
      throw sandboxError("there aren't enough credits to wake the sandbox.");
    case "not-wakeable":
      if (isSandboxTerminalState(answer.state)) {
        throw new TaskSandboxNeedsFreshKeyError(
          "the sandbox is no longer available.",
        );
      }
      throw unreachableTaskHost();
    case "failed":
      if (answer.detail === SANDBOX_WAKE_TIMEOUT_DETAIL) {
        throw sandboxError(
          "the sandbox didn't become ready in time. Run the same command to check again.",
        );
      }
      throw sandboxError(
        sandboxWakeCapacityRefusalMessage(answer.failureCode) ??
          "couldn't wake the sandbox.",
      );
    case "wake-not-available":
      throw sandboxError("couldn't wake the sandbox.");
  }
}

async function waitForConfiguredHost(
  cloud: TaskCloud,
  hostId: string,
  last: SandboxSummary,
  refresh: () => Promise<SandboxSummary | null | undefined>,
): Promise<HostListItem> {
  if (last.guestConfigured !== false) return waitForTaskHost(cloud, hostId);
  const hosts = await readTaskHosts(cloud).catch((error: unknown) => {
    if (
      error instanceof CliError &&
      error.code === CLI_ERROR_CODES.AUTH_NETWORK
    )
      return [];
    throw error;
  });
  const offline =
    hosts.find((item) => item.hostId === hostId)?.status.connectivity ===
    "offline";
  requireSetup(sandboxAsReported(last, offline));

  // Connectivity only permits another read. The original sandbox must still
  // be awake and usable before a withheld failure can release placement.
  const host = await waitForTaskHost(cloud, hostId);
  const current = await refresh();
  if (current?.state !== "awake" || current.frozen) throw unreachableTaskHost();
  requireSetup(current);
  return host;
}

function requireSetup(row: SandboxSummary): void {
  if (row.guestConfigured === false) {
    throw sandboxError(
      "sandbox setup didn't finish. Check the sandbox in Traycer, then retry.",
    );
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

function isUnauthorized401(answer: {
  readonly kind: string;
  readonly status?: number;
}): boolean {
  return answer.kind === "unauthorized" && answer.status === 401;
}

function isAborted(signal: AbortSignal | null): boolean {
  return signal?.aborted === true;
}

function startWakeBudget(
  ms: number,
  lifetime: AbortController,
): SandboxWakeBudget {
  let timer: NodeJS.Timeout | undefined;
  const elapsed = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      resolve();
      lifetime.abort();
    }, ms);
  });
  return {
    elapsed,
    cancel: () => {
      clearTimeout(timer);
      lifetime.abort();
    },
  };
}

function sandboxError(message: string) {
  return cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message: `traycer: ${message}`,
    details: null,
    exitCode: 1,
  });
}
