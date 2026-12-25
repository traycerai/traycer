import { AppState } from "react-native";
import { automationTerminalTarget } from "@/lib/sandboxes/automation-terminal-target";
import { suspendAskedSessions } from "@/lib/sandboxes/suspend-asked-sessions";
import {
  sandboxStateAwake,
  sandboxStateMoving,
} from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxDestroyBatchGuard } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { teamBundleBalanceMc } from "@/components/hosts/sandbox-create-model";
import { MANAGED_PROFILE_IDENTITY_CAPABILITY } from "@traycer-clients/shared/environment/authn-environment-schemas";
import {
  putConfigurationItem,
  readConfigurationItemKind,
} from "@traycer-clients/shared/environment/configuration-settings";
import { readTeamBundleRemaining } from "@traycer-clients/shared/environment/team-bundle-balance";
import { updateHostVersionPolicyViaHttp } from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  cancelSandboxWakeViaHttp,
  createAnswerNeedsFreshKey,
  createSandboxViaHttp,
  destroySandboxViaHttp,
  fetchSandboxCatalogueViaHttp,
  fetchSandboxCostViaHttp,
  fetchSandboxCostsViaHttp,
  getSandboxAutomationViaHttp,
  isSandboxTerminalState,
  keepSandboxViaHttp,
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  runSandboxVerbViaHttp,
  sandboxCapacityWait,
  updateSandboxVersionPolicyViaHttp,
  type SandboxControlFailure,
  type SandboxDestroyGuard,
  type SandboxLifecycleVerbFetchResult,
  type SandboxWakeVerb,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { fetchSandboxGrantsViaHttp } from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  SANDBOX_DEFAULTS_KEY,
  SANDBOX_DEFAULTS_KIND,
  sandboxDefaultsOf,
  type ConfigurationSandboxDefaults,
} from "@traycer-clients/shared/sandboxes/sandbox-defaults";
import type { SandboxConfigurationDefaults } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { SandboxGrantsSummary } from "@traycer/protocol/host/sandbox-secrets";
import {
  SANDBOX_REFUSAL_CODE_BUSY,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxAutomationResponse,
  type SandboxCatalogue,
  type SandboxCatalogueReadinessRequest,
  type SandboxCost,
  type SandboxCreateRequest,
  type SandboxLifecycleVerb,
  type SandboxPatchRequest,
  type SandboxSummary,
  type UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import type { ResponseOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ComputerClient } from "../../../../client";
import type { AccountReads } from "../../accountReads";
import { rpc } from "../../controls";
import { Cell, Cells, Held } from "../cell";
import { SandboxRefused, fleetOf, sandboxAccess, type Fleet } from "../fleet";
import { followResume, sentResume, type SeenResume } from "./resume";
import { sampleCatalogue, sampleCosts } from "./sample";

type RowVerb = SandboxLifecycleVerb | "destroy";
export type HostStatus = ResponseOfMethod<HostRpcRegistry, "host.status">;
type SetupRepair = ResponseOfMethod<
  HostRpcRegistry,
  "host.sandbox.repairGuestConfiguration"
>;

/** One verb of a sandbox: under way, or refused and not yet tried again. */
export interface Operation {
  readonly id: number;
  readonly verb: RowVerb;
  /** Null while it runs. */
  readonly error: Error | null;
  /** The state at rest it was pressed from. */
  readonly from: HostSandboxState | null;
}

export type SettingsRetry = "retry-applying" | "repair-setup";

/** What this person has under way on one sandbox. */
export interface Activity {
  readonly operation: Operation | null;
  /**
   * The newest operation, where it failed. It stays once the sandbox has moved
   * on and the row has dropped it.
   */
  readonly failure: Operation | null;
  readonly settings: SettingsRetry | "failed" | null;
  readonly cancelling: boolean;
  /** The wake whose cancel was refused. */
  readonly cancelFailed: string | null;
  /** A rename, new idle settings or another seven days is being saved. */
  readonly saving: boolean;
  /** A sandbox that never started is being created again. */
  readonly recreating: boolean;
  /** The refused operation Add credits was opened for. */
  readonly creditsOpenedFor: number | null;
}

export const NO_ACTIVITY: Activity = {
  operation: null,
  failure: null,
  settings: null,
  cancelling: false,
  cancelFailed: null,
  saving: false,
  recreating: false,
  creditsOpenedFor: null,
};

/**
 * How a Suspend was confirmed: with every open session named in the question,
 * or anyway, after a plain one was refused for being in use.
 */
export type SuspendPress =
  | { readonly kind: "asked"; readonly asked: readonly string[] }
  | { readonly kind: "force" };

const SKIPPED_BECAUSE = {
  idle: "no longer idle",
  awake: "now awake",
  "out-of-credits": "now out of credits",
  "credits-back": "no longer out of credits",
  authority: "no longer available to destroy",
};
type SkippedReason = keyof typeof SKIPPED_BECAUSE;

/** A batch left this sandbox alone: it is not as the person was shown it. */
export class DestroySkipped extends Error {
  constructor(reason: SkippedReason) {
    super(`${SKIPPED_BECAUSE[reason]}, left as it is`);
  }
}

/** Why a sandbox a batch may no longer destroy is left, or null to go on. */
function refusedByGuard(
  guard: SandboxDestroyBatchGuard,
  row: SandboxSummary,
): SkippedReason | null {
  switch (guard) {
    case "none":
      return null;
    case "not-awake":
      return sandboxStateAwake(row.state) ? "awake" : null;
    case "out-of-credits":
      return row.frozen ? null : "credits-back";
    case "out-of-credits-asleep":
      if (!row.frozen) return "credits-back";
      return sandboxStateAwake(row.state) ? "awake" : null;
    case "idle":
    case "offline": {
      const rests =
        row.state === "stopped" ||
        row.state === "failed" ||
        (guard === "idle" && row.state === "suspended");
      if (!rests) return "idle";
      return row.frozen ? "out-of-credits" : null;
    }
  }
}

/** What the server checks again; it refuses an unfunded sandbox under either. */
function serverGuard(guard: SandboxDestroyBatchGuard): SandboxDestroyGuard {
  if (guard === "idle") return true;
  return guard === "offline" ? "offline" : false;
}

export class SignInNeeded extends Error {
  constructor() {
    super("Sign in to change sandboxes.");
  }
}

export const REPAIR_METHOD = "host.sandbox.repairGuestConfiguration";
const STATUS_POLL_MS = 15_000;
const SETTINGS_POLL_MS = 30_000;
const AUTOMATION_POLL_MS = 60_000;
const WAKE_POLL_MS = 2_000;
/** A host that just woke can take a few seconds to answer. */
const DIALS = 5;

/** The state at rest a sandbox is in, or is headed for while it moves. */
function restOf(state: HostSandboxState): HostSandboxState | null {
  switch (state) {
    case "creating":
    case "resuming":
    case "starting":
      return "awake";
    case "suspending":
      return "suspended";
    case "stopping":
      return "stopped";
    case "destroying":
      return null;
    default:
      return state;
  }
}

function atRest(state: HostSandboxState | null): boolean {
  return state === "stopped" || state === "suspended" || state === "released";
}

function asError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error("Couldn’t reach the sandbox service.");
}

/** A read's own error, as the words a page shows beside Try again. */
export function readError(error: unknown): Error {
  return error instanceof SandboxRefused
    ? new SandboxOperationError(error.failure)
    : asError(error);
}

const isAuthority = (failure: SandboxControlFailure) =>
  failure.kind === "unauthorized" ||
  (failure.kind === "refused" &&
    (failure.status === 403 || failure.status === 404));

const isGone = (failure: SandboxControlFailure) =>
  failure.kind === "refused" && failure.code === SANDBOX_REFUSAL_CODE_NOT_FOUND;

const isConflict = (failure: SandboxControlFailure) =>
  failure.kind === "refused" &&
  failure.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT;

interface Access {
  readonly baseUrl: string;
  readonly bearer: string;
  readonly proxy: string | null;
}

const services = new WeakMap<Fleet, SandboxService>();

/** One Automations host: a pod, or the first of an environment that has none. */
export const automationKey = (
  sandboxId: string | null,
  teamEnvironmentId: string | null,
) => sandboxId ?? `new:${teamEnvironmentId ?? ""}`;

export const grantsKey = ({ hostId, environmentId }: SandboxSummary) =>
  `${hostId}\n${environmentId ?? ""}`;

/** Nobody is shown this: the screen that asked is gone. */
const LEFT = "No longer needed.";

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error(LEFT));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export function sandboxServiceOf(computer: ComputerClient): SandboxService {
  const fleet = fleetOf(computer);
  const held = services.get(fleet);
  if (held !== undefined) return held;
  const service = new SandboxService(
    fleet,
    computer.remote === null ? null : (computer.accountReads ?? null),
  );
  services.set(fleet, service);
  return service;
}

/**
 * What the sandbox pages read and write, once per account. A write's answer
 * goes onto the shared list, and every write reads the lists again.
 */
export class SandboxService {
  /** By sandbox id. */
  readonly activity = new Held<ReadonlyMap<string, Activity>>(new Map());
  readonly costs: Cell<UserSandboxCost>;
  readonly catalogue: Cell<SandboxCatalogue>;
  readonly user: Cell<AuthenticatedUser | null>;
  /** By environment id, or "" for Personal. */
  readonly automation: Cells<SandboxAutomationResponse>;
  /** Each team's credits in millicredits, by its handle; null is unknown. */
  readonly balances: Cells<{ readonly balanceMc: number | null }>;
  readonly defaults: Cells<ConfigurationSandboxDefaults>;
  /** What each awake sandbox's host says of itself, by host id. */
  readonly status: Cells<HostStatus>;
  readonly settings: Cells<EnvironmentStatusResponseV11>;
  /** By sandbox id: its own charges, with every operation they were for. */
  readonly ledger: Cells<{ readonly cost: SandboxCost | null }>;
  /** By `grantsKey`. No summary is a sandbox that was never granted any. */
  readonly grants: Cells<{ readonly summary: SandboxGrantsSummary | null }>;
  /** By sandbox id. */
  readonly resumes = new Held<ReadonlyMap<string, SeenResume>>(new Map());
  /** The Automations hosts being opened, by `automationKey`. */
  readonly opening = new Held<ReadonlySet<string>>(new Set());
  private operations = 0;
  /** The request key of each failed sandbox's Retry, by its id. */
  private readonly createKeys = new Map<string, string>();

  constructor(
    readonly fleet: Fleet,
    readonly account: AccountReads | null,
  ) {
    this.costs = new Cell<UserSandboxCost>(async () => {
      if (account === null) return sampleCosts;
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      const result = await fetchSandboxCostsViaHttp(baseUrl, bearer, proxy);
      if (result.kind !== "ok") throw new SandboxRefused(result);
      return result.costs;
    }, null);
    this.catalogue = new Cell<SandboxCatalogue>(async () => {
      if (account === null) return sampleCatalogue;
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      const result = await fetchSandboxCatalogueViaHttp(
        baseUrl,
        bearer,
        proxy,
        null,
      );
      if (result.kind !== "ok") throw new SandboxRefused(result);
      return result.catalogue;
    }, null);
    this.user = new Cell<AuthenticatedUser | null>(
      async () => (account === null ? null : account.user()),
      null,
    );
    this.automation = new Cells<SandboxAutomationResponse>(async (id) => {
      if (account === null)
        return { available: false, sandbox: null, pods: [] };
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      const result = await getSandboxAutomationViaHttp(
        baseUrl,
        bearer,
        proxy,
        id === "" ? null : id,
      );
      if (result.kind !== "ok") throw new SandboxRefused(result);
      return result.automation;
    }, AUTOMATION_POLL_MS);
    this.balances = new Cells(async (handle) => {
      if (account === null) return { balanceMc: null };
      const left = await readTeamBundleRemaining(account.cloud, handle);
      return { balanceMc: left === null ? null : teamBundleBalanceMc(left) };
    }, null);
    this.defaults = new Cells<ConfigurationSandboxDefaults>(async (id) => {
      if (account === null) return { defaults: null, revision: null };
      const { items } = await readConfigurationItemKind(
        account.cloud,
        id,
        SANDBOX_DEFAULTS_KIND,
        [MANAGED_PROFILE_IDENTITY_CAPABILITY],
        account.signal,
      );
      return sandboxDefaultsOf(items);
    }, null);
    this.status = new Cells<HostStatus>(async (hostId) => {
      const resumed = this.resumedOn(hostId);
      try {
        const remote = await fleet.connections.open(hostId);
        const status = await rpc(remote, "host.status", {});
        if (resumed !== null) this.reported(resumed);
        return status;
      } catch (error) {
        // A sandbox that fell asleep answers nothing. The list says so before
        // this read is called a failure.
        await fleet.sandboxes.refresh();
        throw error;
      }
    }, STATUS_POLL_MS);
    this.settings = new Cells<EnvironmentStatusResponseV11>(
      async (hostId) =>
        rpc(await fleet.connections.open(hostId), "environment.status", {}),
      SETTINGS_POLL_MS,
    );
    this.ledger = new Cells(async (sandboxId) => {
      if (account === null) return { cost: null };
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      const result = await fetchSandboxCostViaHttp(
        baseUrl,
        bearer,
        proxy,
        sandboxId,
      );
      if (result.kind !== "ok") throw new SandboxRefused(result);
      return { cost: result.cost };
    }, null);
    this.grants = new Cells(async (key) => {
      if (account === null) return { summary: null };
      const [hostId = "", environmentId = ""] = key.split("\n");
      const bearer = account.bearer();
      const result =
        bearer === null
          ? ({ kind: "unauthorized" } as const)
          : await fetchSandboxGrantsViaHttp(
              account.authnBaseUrl,
              bearer,
              environmentId === "" ? null : environmentId,
              hostId,
            );
      if (result.kind === "ok") return { summary: result.summary };
      if (result.kind === "not-found") return { summary: null };
      throw new Error(
        result.kind === "unauthorized"
          ? "Sign in again to see this sandbox's secrets."
          : "Couldn't load this sandbox's secrets.",
      );
    }, null);
    fleet.sandboxes.peek(() => {
      this.prune();
      this.followResumes();
    });
  }

  activityOf(id: string): Activity {
    return this.activity.get().get(id) ?? NO_ACTIVITY;
  }

  rowOf(id: string): SandboxSummary | null {
    const { data } = this.fleet.sandboxes.getSnapshot();
    return data?.find((row) => row.id === id) ?? null;
  }

  readonly refresh = (): Promise<unknown> =>
    Promise.all([
      this.fleet.sandboxes.refresh(),
      this.fleet.hosts.refresh(),
      this.costs.refresh(),
    ]);

  /** Suspend and Stop, and a Resume or Start until it is awake or refused. */
  readonly run = async (
    row: SandboxSummary,
    verb: SandboxLifecycleVerb,
    suspend: SuspendPress | null,
  ): Promise<void> => {
    await this.operate(row, verb, async () => {
      if (suspend?.kind === "force" && !this.unchanged(row))
        throw new Error(
          "This sandbox changed. Check its status and try again.",
        );
      let result =
        verb === "start" || verb === "resume"
          ? await this.wake(row, verb)
          : await this.send(row.id, verb, suspend?.kind === "force", false);
      if (
        suspend?.kind === "asked" &&
        result !== null &&
        (await this.askedCovers(row, suspend.asked, result))
      )
        result = await this.send(row.id, verb, true, false);
      if (result === null) return;
      if (result.kind === "ok") {
        if (result.sandbox !== undefined) this.record(result.sandbox);
      } else if (!isGone(result)) throw new SandboxOperationError(result);
    });
    this.reread();
  };

  /**
   * Wakes an Automations host, creating it on its first use, and answers its
   * host id once it can be reached. A named team pod is looked up first.
   */
  readonly wakeAutomation = async (
    sandboxId: string | null,
    teamEnvironmentId: string | null,
    signal: AbortSignal,
  ): Promise<string> => {
    const row = sandboxId === null ? null : this.rowOf(sandboxId);
    if (row?.state === "awake") return this.reach(row.hostId, signal);
    const key = automationKey(sandboxId, teamEnvironmentId);
    this.opening.set(new Set(this.opening.get()).add(key));
    try {
      const pods =
        teamEnvironmentId === null ? [] : await this.podsOf(teamEnvironmentId);
      const target = automationTerminalTarget(
        sandboxId,
        teamEnvironmentId,
        pods,
      );
      if (target === undefined) throw new Error("This host no longer exists.");
      const { baseUrl, bearer, proxy } = await this.access();
      const result = await openSandboxAutomationViaHttp(
        baseUrl,
        bearer,
        proxy,
        target,
      );
      if (result.kind !== "ok") throw new SandboxOperationError(result);
      this.record(result.sandbox);
      if (!result.settled) await this.awake(result.sandbox.id, signal);
      return await this.reach(result.sandbox.hostId, signal);
    } finally {
      const left = new Set(this.opening.get());
      left.delete(key);
      this.opening.set(left);
      this.reread();
    }
  };

  /**
   * A sandbox's host id once it can be reached, waking it first where it
   * rests. Null where the wake was refused, which its row says.
   */
  readonly wakeToOpen = async (
    row: SandboxSummary,
    verb: SandboxWakeVerb,
    signal: AbortSignal,
  ): Promise<string | null> => {
    if (this.rowOf(row.id)?.state !== "awake") {
      await this.run(row, verb, null);
      if (this.activityOf(row.id).operation !== null) return null;
      await this.awake(row.id, signal);
    }
    return this.reach(row.hostId, signal);
  };

  private async podsOf(environmentId: string) {
    const cell = this.automation.of(environmentId);
    await cell.reread();
    const { data, failed } = cell.getSnapshot();
    if (failed || data === null)
      throw new Error("Couldn't look up this host. Try again.");
    return data.pods;
  }

  /** Waits until the list shows a sandbox awake, or shows that it will not be. */
  private async awake(id: string, signal: AbortSignal): Promise<void> {
    const { sandboxes } = this.fleet;
    let listed = this.rowOf(id) !== null;
    for (;;) {
      if (signal.aborted) throw new Error(LEFT);
      await sandboxes.reread();
      const row = this.rowOf(id);
      if (row?.state === "awake" && !row.frozen) return;
      const waiting = row !== null && sandboxCapacityWait(row) !== null;
      const ended =
        row === null
          ? listed
          : row.frozen || !(waiting || sandboxStateMoving(row.state));
      if (ended && !sandboxes.getSnapshot().failed)
        throw new Error("It stopped before it was awake. Try again.");
      listed ||= row !== null;
      await pause(WAKE_POLL_MS, signal);
    }
  }

  private async reach(hostId: string, signal: AbortSignal): Promise<string> {
    for (let left = DIALS; ; left -= 1) {
      if (signal.aborted) throw new Error(LEFT);
      try {
        await this.fleet.connections.open(hostId);
        return hostId;
      } catch (error) {
        if (left === 1) throw error;
        await pause(WAKE_POLL_MS, signal);
      }
    }
  }

  /** Ends one sandbox and its disk, whatever runs on it. */
  readonly destroy = async (row: SandboxSummary): Promise<void> => {
    await this.operate(row, "destroy", async () => {
      const failure = await this.sendDestroy(row, false);
      if (failure === null) return;
      if (!isGone(failure)) throw new SandboxOperationError(failure);
      this.forget(row.id);
    });
    this.reread();
  };

  /**
   * One sandbox of a batch, checked first against a list newer than the
   * question. A batch cannot tell a sandbox already destroyed from one it may
   * no longer reach, so one that was not found is left as it is.
   */
  readonly destroyChecked = (
    row: SandboxSummary,
    guard: SandboxDestroyBatchGuard,
    readList: () => Promise<readonly SandboxSummary[]>,
  ): Promise<Error | null> =>
    this.operate(row, "destroy", async () => {
      const listed = (await readList()).find((other) => other.id === row.id);
      if (listed === undefined) return;
      if (listed.kind === "automation") throw new DestroySkipped("authority");
      const moved = refusedByGuard(guard, listed);
      if (moved !== null) throw new DestroySkipped(moved);
      const checked = serverGuard(guard);
      const failure = await this.sendDestroy(listed, checked);
      if (failure === null) return;
      if (isAuthority(failure)) throw new DestroySkipped("authority");
      if (checked !== false && isConflict(failure))
        throw new DestroySkipped("idle");
      throw new SandboxOperationError(failure);
    });

  private async sendDestroy(
    row: SandboxSummary,
    guard: SandboxDestroyGuard,
  ): Promise<SandboxControlFailure | null> {
    const { baseUrl, bearer, proxy } = await this.access();
    const result = await destroySandboxViaHttp(
      baseUrl,
      bearer,
      proxy,
      row.id,
      guard,
      true,
    );
    if (result.kind !== "ok") return result;
    if (result.settled) this.forget(row.id);
    else if (result.sandbox !== undefined) this.record(result.sandbox);
    return null;
  }

  readonly cancelWake = async (
    id: string,
    operationId: string,
  ): Promise<void> => {
    if (this.activityOf(id).cancelling) return;
    this.note(id, { cancelling: true, cancelFailed: null });
    let refused = false;
    try {
      const { baseUrl, bearer, proxy } = await this.access();
      const result = await cancelSandboxWakeViaHttp(
        baseUrl,
        bearer,
        proxy,
        id,
        operationId,
        null,
      );
      if (result.kind !== "ok") {
        refused = true;
        // The wake may have ended first, which leaves nothing to cancel.
        if (isConflict(result) || isGone(result)) {
          await this.fleet.sandboxes.reread();
          const row = this.rowOf(id);
          refused =
            row !== null &&
            sandboxCapacityWait(row)?.operationId === operationId;
        }
      }
    } catch {
      refused = true;
    }
    this.note(id, {
      cancelling: false,
      cancelFailed: refused ? operationId : null,
    });
    this.reread();
  };

  /** Renames a sandbox or changes when it sleeps; null leaves a field alone. */
  readonly patch = (
    id: string,
    request: SandboxPatchRequest,
  ): Promise<"saved" | "gone"> =>
    this.save(id, ({ baseUrl, bearer, proxy }) =>
      patchSandboxViaHttp(baseUrl, bearer, proxy, id, request),
    );

  readonly keep = (id: string): Promise<"saved" | "gone"> =>
    this.save(id, ({ baseUrl, bearer, proxy }) =>
      keepSandboxViaHttp(baseUrl, bearer, proxy, id),
    );

  /** A team's sandbox takes this from the sandbox service, others by host. */
  async setAutoUpdate(
    row: SandboxSummary,
    ofTeam: boolean,
    auto: boolean,
  ): Promise<void> {
    const input = {
      updatePolicy: auto ? "auto" : "manual",
      desiredVersion: undefined,
      force: undefined,
    } as const;
    try {
      if (ofTeam) {
        const { baseUrl, bearer, proxy } = await this.access();
        const result = await updateSandboxVersionPolicyViaHttp(
          baseUrl,
          bearer,
          proxy,
          row.id,
          input,
        );
        if (result.kind !== "ok") throw new SandboxOperationError(result);
        return;
      }
      const account = this.signedIn();
      const bearer = account.bearer();
      if (bearer === null) throw new Error("Sign in again to try that.");
      const result = await updateHostVersionPolicyViaHttp(
        account.authnBaseUrl,
        bearer,
        row.hostId,
        input,
      );
      switch (result.kind) {
        case "ok":
          return;
        case "not-found":
          throw new Error("This host is no longer available.");
        case "invalid":
          throw new Error("That update wasn't valid.");
        case "unauthorized":
          throw new Error("Sign in again to try that.");
        case "network-error":
          throw new Error("Couldn't reach Traycer to update this host.");
      }
    } finally {
      await this.fleet.hosts.reread();
    }
  }

  /** Applies the environment's settings to an awake sandbox again. */
  readonly retrySettings = async (row: SandboxSummary): Promise<void> => {
    if (this.applying(row.id)) return;
    this.note(row.id, { settings: "retry-applying" });
    let applied = false;
    try {
      const answer = await this.sendRepair(row, globalThis.crypto.randomUUID());
      applied = answer.settingsApplied;
    } catch {
      applied = false;
    }
    this.note(row.id, { settings: applied ? null : "failed" });
    this.rereadSettings(row);
  };

  /**
   * Repairs an awake sandbox's own setup and says whether that worked, or null
   * while its settings are already being applied.
   */
  readonly repairSetup = async (
    row: SandboxSummary,
  ): Promise<SetupRepair | null> => {
    const { settings } = this.activityOf(row.id);
    if (this.applying(row.id)) return null;
    this.note(row.id, { settings: "repair-setup" });
    try {
      return await this.sendRepair(row, null);
    } finally {
      // It says nothing of the settings, so their own failure stands.
      this.note(row.id, { settings });
      this.rereadSettings(row);
    }
  };

  private applying(id: string): boolean {
    const { settings } = this.activityOf(id);
    return settings !== null && settings !== "failed";
  }

  private async sendRepair(
    row: SandboxSummary,
    operationId: string | null,
  ): Promise<SetupRepair> {
    const remote = await this.fleet.connections.open(row.hostId);
    return rpc(remote, REPAIR_METHOD, { operationId });
  }

  private rereadSettings(row: SandboxSummary) {
    void this.settings.of(row.hostId).reread();
    this.reread();
  }

  async create(request: SandboxCreateRequest): Promise<SandboxSummary> {
    const { baseUrl, bearer, proxy } = await this.access();
    const result = await createSandboxViaHttp(baseUrl, bearer, proxy, request);
    if (result.kind !== "ok") {
      this.reread();
      throw new SandboxOperationError(result);
    }
    this.record(result.accepted.sandbox);
    this.reread();
    return result.accepted.sandbox;
  }

  /**
   * Creates a sandbox that never started again. The key stays the same until
   * the server has settled it, so a Retry after a lost answer makes one.
   */
  async recreate(row: SandboxSummary): Promise<void> {
    if (this.activityOf(row.id).recreating) return;
    const clientRequestId =
      this.createKeys.get(row.id) ?? globalThis.crypto.randomUUID();
    this.createKeys.set(row.id, clientRequestId);
    this.note(row.id, { recreating: true });
    try {
      const made = await this.create({
        os: row.os,
        cpus: row.cpus,
        memoryMb: row.memoryMb,
        diskMb: row.diskMb,
        region: row.region,
        displayName: row.displayName,
        idleMinutes: row.idleMinutes,
        burst: false,
        createdByHostId: null,
        createdByAgentId: null,
        environmentId: row.environmentId,
        // A row's null is never; on a create, null uses the default.
        destroyAfterRestingMinutes: row.destroyAfterRestingMinutes ?? 0,
        createdByTaskId: null,
        clientRequestId,
      });
      if (isSandboxTerminalState(made.state)) this.createKeys.delete(row.id);
    } catch (error) {
      if (
        error instanceof SandboxOperationError &&
        createAnswerNeedsFreshKey(error.failure)
      )
        this.createKeys.delete(row.id);
      throw error;
    } finally {
      this.note(row.id, { recreating: false });
    }
  }

  /** The startup time of one shape, as the server words it for the sheet. */
  async readiness(
    context: SandboxCatalogueReadinessRequest,
  ): Promise<SandboxCatalogue> {
    const { baseUrl, bearer, proxy } = await this.access();
    const result = await fetchSandboxCatalogueViaHttp(
      baseUrl,
      bearer,
      proxy,
      context,
    );
    if (result.kind !== "ok") throw new SandboxOperationError(result);
    return result.catalogue;
  }

  async saveDefaults(
    environmentId: string,
    revision: number | null,
    defaults: SandboxConfigurationDefaults,
  ) {
    try {
      return await putConfigurationItem(this.signedIn().cloud, {
        environmentId,
        kind: SANDBOX_DEFAULTS_KIND,
        key: SANDBOX_DEFAULTS_KEY,
        os: null,
        value: { ...defaults },
        revision,
        from: null,
      });
    } finally {
      await this.defaults.of(environmentId).reread();
    }
  }

  /** A read of the list newer than this call. */
  async freshList(): Promise<readonly SandboxSummary[]> {
    this.signedIn();
    await this.fleet.sandboxes.reread();
    const { data, failed, error } = this.fleet.sandboxes.getSnapshot();
    if (!failed && data !== null) return data;
    if (error instanceof SandboxRefused && isAuthority(error.failure))
      throw new DestroySkipped("authority");
    throw readError(error);
  }

  noteCreditsOpened(id: string) {
    const { operation } = this.activityOf(id);
    this.note(id, { creditsOpenedFor: operation?.id ?? null });
  }

  readonly reread = () => {
    void this.fleet.hosts.reread();
    void this.fleet.sandboxes.reread();
    void this.costs.reread();
  };

  signedIn(): AccountReads {
    if (this.account === null) throw new SignInNeeded();
    return this.account;
  }

  private async access(): Promise<Access> {
    return sandboxAccess(this.signedIn());
  }

  private note(id: string, change: Partial<Activity>) {
    const next = new Map(this.activity.get());
    next.set(id, { ...this.activityOf(id), ...change });
    this.activity.set(next);
  }

  private async operate(
    row: SandboxSummary,
    verb: RowVerb,
    send: () => Promise<void>,
  ): Promise<Error | null> {
    const running = this.activityOf(row.id).operation;
    if (running !== null && running.error === null) return null;
    this.operations += 1;
    const operation: Operation = {
      id: this.operations,
      verb,
      error: null,
      from: restOf(this.rowOf(row.id)?.state ?? row.state),
    };
    this.setResume(
      row.id,
      verb === "resume" ? sentResume(this.rowOf(row.id) ?? row) : null,
    );
    this.note(row.id, { operation, failure: null });
    try {
      await send();
      this.note(row.id, { operation: null });
      return null;
    } catch (thrown) {
      const error = asError(thrown);
      if (verb === "resume") this.setResume(row.id, null);
      const refused = { ...operation, error };
      const skipped = error instanceof DestroySkipped;
      this.note(row.id, {
        // A skip says what the batch met, whatever the sandbox does next.
        operation: skipped ? { ...refused, from: null } : refused,
        failure: skipped ? null : refused,
      });
      return error;
    }
  }

  private async save(
    id: string,
    send: (
      access: Access,
    ) => Promise<
      | { readonly kind: "ok"; readonly sandbox?: SandboxSummary }
      | SandboxControlFailure
    >,
  ): Promise<"saved" | "gone"> {
    this.note(id, { saving: true });
    try {
      const result = await send(await this.access());
      if (result.kind === "ok") {
        if (result.sandbox !== undefined) this.record(result.sandbox);
        return "saved";
      }
      if (isGone(result)) return "gone";
      throw new SandboxOperationError(result);
    } finally {
      this.note(id, { saving: false });
      this.reread();
    }
  }

  private async send(
    id: string,
    verb: SandboxLifecycleVerb,
    force: boolean,
    waitForCapacity: boolean,
  ): Promise<SandboxLifecycleVerbFetchResult> {
    const { baseUrl, bearer, proxy } = await this.access();
    return runSandboxVerbViaHttp(
      baseUrl,
      bearer,
      proxy,
      id,
      verb,
      null,
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
      waitForCapacity,
      true,
      force,
    );
  }

  /**
   * A Resume or Start may hold its answer while the sandbox waits for room.
   * The list is read meanwhile, so the row can offer to cancel that wait, and
   * null leaves the outcome to the list.
   */
  private async wake(
    row: SandboxSummary,
    verb: SandboxWakeVerb,
  ): Promise<SandboxLifecycleVerbFetchResult | null> {
    const initial = this.rowOf(row.id) ?? row;
    if (initial.state === "starting" || initial.state === "resuming")
      return null;
    if (initial.capacityWaitSupported !== true)
      return this.send(row.id, verb, false, false);
    const { sandboxes } = this.fleet;
    let observed: string | undefined;
    let superseded: () => void = () => undefined;
    const ended = new Promise<null>((resolve) => {
      superseded = () => resolve(null);
    });
    const stop = sandboxes.peek(() => {
      const now = this.rowOf(row.id);
      const operationId = now?.wakeOperationId;
      if (
        now === null ||
        now.lastTransitionAt < initial.lastTransitionAt ||
        operationId === undefined ||
        operationId === initial.wakeOperationId
      )
        return;
      if (
        (observed !== undefined && observed !== operationId) ||
        atRest(now.state)
      )
        superseded();
      observed = operationId;
    });
    const poll = setInterval(() => {
      if (AppState.currentState === "active") void sandboxes.refresh();
    }, WAKE_POLL_MS);
    try {
      const result = await Promise.race([
        this.send(row.id, verb, false, true),
        ended,
      ]);
      if (result === null) return null;
      if (result.kind !== "ok" && !isConflict(result)) return result;
      const now = this.rowOf(row.id);
      if (now !== null && sandboxCapacityWait(now) !== null) return null;
      if (result.kind !== "ok") return result;
      if (result.settled && atRest(result.state)) return null;
      return observed !== undefined && result.wakeOperationId !== observed
        ? null
        : result;
    } finally {
      clearInterval(poll);
      stop();
    }
  }

  /** Whether the row still is the one a "Suspend anyway" question was about. */
  private unchanged(asked: SandboxSummary): boolean {
    const { failed } = this.fleet.sandboxes.getSnapshot();
    const row = this.rowOf(asked.id);
    return (
      !failed &&
      row !== null &&
      row.state === "awake" &&
      row.hostId === asked.hostId &&
      row.environmentId === asked.environmentId &&
      row.lastTransitionAt === asked.lastTransitionAt &&
      !row.frozen &&
      !row.updating
    );
  }

  /**
   * Whether the yes already given answers this refusal: the sessions the
   * question named are all that keeps the sandbox in use, as its host says now.
   */
  private async askedCovers(
    row: SandboxSummary,
    asked: readonly string[],
    result: SandboxLifecycleVerbFetchResult,
  ): Promise<boolean> {
    if (
      result.kind !== "refused" ||
      result.code !== SANDBOX_REFUSAL_CODE_BUSY ||
      result.forceSuspendSupported !== true
    )
      return false;
    try {
      const remote = await this.fleet.connections.open(row.hostId);
      const status = await rpc(remote, "host.status", {});
      // In use with no agent or terminal at work: something the list leaves out.
      if (!status.busySessionCount) return false;
      const open = suspendAskedSessions(
        status.sessions,
        status.busyBreakdown?.shells ?? null,
      );
      return open !== null && open.every((id) => asked.includes(id));
    } catch {
      return false;
    }
  }

  private record(row: SandboxSummary) {
    if (row.destroyedAt !== null) {
      this.forget(row.id);
      return;
    }
    if (this.fleet.sandboxes.getSnapshot().data === null) return;
    this.fleet.sandboxes.set((rows) => {
      const listed = rows ?? [];
      const held = listed.find((other) => other.id === row.id);
      if (held === undefined) return [...listed, row];
      return held.lastTransitionAt > row.lastTransitionAt
        ? listed
        : listed.map((other) => (other.id === row.id ? row : other));
    });
  }

  private forget(id: string) {
    if (this.fleet.sandboxes.getSnapshot().data === null) return;
    this.fleet.sandboxes.set((rows) =>
      (rows ?? []).filter((row) => row.id !== id),
    );
  }

  private setResume(id: string, resume: SeenResume | null) {
    const held = this.resumes.get();
    if ((held.get(id) ?? null) === resume) return;
    const next = new Map(held);
    if (resume === null) next.delete(id);
    else next.set(id, resume);
    this.resumes.set(next);
  }

  /** The sandbox of `hostId`, where a Resume of it was seen. */
  private resumedOn(hostId: string): string | null {
    const { data } = this.fleet.sandboxes.getSnapshot();
    const id = data?.find((row) => row.hostId === hostId)?.id;
    return id !== undefined && this.resumes.get().has(id) ? id : null;
  }

  private reported(id: string) {
    const resume = this.resumes.get().get(id);
    if (resume !== undefined && !resume.reported)
      this.setResume(id, { ...resume, reported: true });
  }

  private followResumes() {
    const { data } = this.fleet.sandboxes.getSnapshot();
    if (data === null) return;
    const held = this.resumes.get();
    const next = new Map<string, SeenResume>();
    for (const row of data) {
      const resume = followResume(row, held.get(row.id) ?? null);
      if (resume !== null) next.set(row.id, resume);
    }
    if (
      next.size !== held.size ||
      [...next].some(([id, resume]) => held.get(id) !== resume)
    )
      this.resumes.set(next);
  }

  /**
   * Drops what a new list settles: a refusal once its sandbox rests in another
   * state than it was pressed from, and everything about one that is gone.
   */
  private prune() {
    const { data } = this.fleet.sandboxes.getSnapshot();
    const held = this.activity.get();
    if (data === null || held.size === 0) return;
    const rows = new Map(data.map((row) => [row.id, row]));
    const next = new Map<string, Activity>();
    let changed = false;
    for (const [id, activity] of held) {
      const row = rows.get(id);
      const { operation } = activity;
      const running = operation !== null && operation.error === null;
      if (row === undefined && !running) {
        changed = true;
        continue;
      }
      const left =
        row !== undefined &&
        operation !== null &&
        !running &&
        !row.updating &&
        !sandboxStateMoving(row.state) &&
        operation.from !== null &&
        operation.from !== row.state;
      if (left) changed = true;
      next.set(id, left ? { ...activity, operation: null } : activity);
    }
    if (changed) this.activity.set(next);
  }
}
