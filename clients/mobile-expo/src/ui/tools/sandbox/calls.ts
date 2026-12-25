import {
  createSandboxViaHttp,
  cancelSandboxWakeViaHttp,
  fetchSandboxCatalogueViaHttp,
  listSandboxesViaHttpWithSignal,
  runSandboxVerbViaHttpWithSignal,
  type SandboxCatalogueFetchResult,
  type SandboxCreateFetchResult,
  type SandboxLifecycleVerbFetchResult,
  type SandboxWakeVerb,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  fetchTeamEnvironmentViaHttp,
  type TeamEnvironmentFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import type {
  SandboxCatalogueReadinessRequest,
  SandboxCreateRequest,
  SandboxSummary,
  SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type { ComputerClient } from "../../../client";
import type { AccountReads } from "../../settings/accountReads";
import { sandboxAccess } from "../../settings/machine/fleet";

/** The signed-in account's sandbox service. */
export interface SandboxCalls {
  /** Every sandbox the account can see, or undefined when the read failed. */
  list(signal: AbortSignal): Promise<readonly SandboxSummary[] | undefined>;
  wake(
    sandboxId: string,
    verb: SandboxWakeVerb,
    gesture: SandboxVerbGesture | null,
    timeoutMs: number,
    waitForCapacity: boolean,
    signal: AbortSignal,
  ): Promise<SandboxLifecycleVerbFetchResult>;
  /** Leaves the queue for room, so the sandbox does not start later. */
  cancelWake(sandboxId: string, operationId: string): Promise<void>;
  create(request: SandboxCreateRequest): Promise<SandboxCreateFetchResult>;
  catalogue(
    context: SandboxCatalogueReadinessRequest | null,
  ): Promise<SandboxCatalogueFetchResult>;
  teamEnvironment(teamId: string): Promise<TeamEnvironmentFetchResult>;
}

const held = new WeakMap<AccountReads, SandboxCalls>();

export function sandboxCalls(computer: ComputerClient): SandboxCalls {
  const account = computer.accountReads;
  if (account === undefined) throw new Error("Reconnect to this computer.");
  const known = held.get(account);
  if (known !== undefined) return known;
  const calls = createCalls(account);
  held.set(account, calls);
  return calls;
}

function createCalls(account: AccountReads): SandboxCalls {
  return {
    async list(signal) {
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      const result = await listSandboxesViaHttpWithSignal(
        baseUrl,
        bearer,
        proxy,
        signal,
      );
      signal.throwIfAborted();
      return result.kind === "ok" ? result.response.sandboxes : undefined;
    },
    async wake(sandboxId, verb, gesture, timeoutMs, waitForCapacity, signal) {
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      return runSandboxVerbViaHttpWithSignal(
        baseUrl,
        bearer,
        proxy,
        sandboxId,
        verb,
        gesture,
        timeoutMs,
        signal,
        waitForCapacity,
        false,
        false,
      );
    },
    async cancelWake(sandboxId, operationId) {
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      await cancelSandboxWakeViaHttp(
        baseUrl,
        bearer,
        proxy,
        sandboxId,
        operationId,
        account.signal,
      );
    },
    async create(request) {
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      return createSandboxViaHttp(baseUrl, bearer, proxy, request);
    },
    async catalogue(context) {
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      return fetchSandboxCatalogueViaHttp(baseUrl, bearer, proxy, context);
    },
    async teamEnvironment(teamId) {
      const bearer = account.bearer();
      return bearer === null
        ? { kind: "unauthorized" }
        : fetchTeamEnvironmentViaHttp(account.authnBaseUrl, bearer, teamId);
    },
  };
}
