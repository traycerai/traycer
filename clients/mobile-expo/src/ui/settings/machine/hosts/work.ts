import { useRef } from "react";
import { deregisterHostViaHttp } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import {
  updateHostVersionPolicyViaHttp,
  type HostVersionPolicyResult,
  type UpdateHostVersionPolicyInput,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import { updateSandboxVersionPolicyViaHttp } from "@traycer-clients/shared/host-client/sandbox-control";
import { busyRestartMessage } from "@/components/host/host-restart-copy";
import { newTransitionId } from "@/components/settings/panels/host-overview-transition-id";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { namedHostSessions } from "@/lib/host/named-host-sessions";
import { toast } from "../../../shell/toast";
import type { AccountReads } from "../../accountReads";
import { rpc } from "../../controls";
import { useSettings } from "../../frame";
import { Held, useHeld } from "../cell";
import { sandboxAccess, type Fleet } from "../fleet";
import { useFleet } from "../inventory";
import type { HostPolicyWriteRoute } from "../reference/host-policy-write-route";
import { ask } from "./ask";
import { sayFailed } from "./failed";
import type { HostState } from "./state";

/** The changes to one computer that are on their way, for all of its pages. */
export interface HostWork {
  readonly restart: boolean;
  readonly rename: boolean;
  /** The version policy being written, shown until the account has it. */
  readonly policy: UpdateHostVersionPolicyInput | null;
  readonly register: boolean;
  readonly deregister: boolean;
}

const IDLE: HostWork = {
  restart: false,
  rename: false,
  policy: null,
  register: false,
  deregister: false,
};

const works = new WeakMap<Fleet, Map<string, Held<HostWork>>>();

function workOf(fleet: Fleet, hostId: string): Held<HostWork> {
  const byHost = works.get(fleet) ?? new Map<string, Held<HostWork>>();
  works.set(fleet, byHost);
  const work = byHost.get(hostId) ?? new Held(IDLE);
  byHost.set(hostId, work);
  return work;
}

export function useHostWork(hostId: string): {
  readonly work: HostWork;
  readonly patch: (change: Partial<HostWork>) => void;
  readonly now: () => HostWork;
} {
  const held = workOf(useFleet(), hostId);
  return {
    work: useHeld(held),
    patch: (change) => held.set({ ...held.get(), ...change }),
    now: held.get,
  };
}

function bearerOf(account: AccountReads): string {
  const bearer = account.bearer();
  if (bearer === null) throw new Error("Sign in again to try that.");
  return bearer;
}

/** Stores what a computer or sandbox should run, on the account's side. */
export async function writeVersionPolicy(
  account: AccountReads,
  route: HostPolicyWriteRoute,
  hostId: string,
  input: UpdateHostVersionPolicyInput,
): Promise<HostVersionPolicyResult> {
  if (route.kind === "sandbox") {
    const { baseUrl, bearer, proxy } = await sandboxAccess(account);
    const result = await updateSandboxVersionPolicyViaHttp(
      baseUrl,
      bearer,
      proxy,
      route.sandboxId,
      input,
    );
    if (result.kind === "ok") return result.result;
    throw new Error(sandboxFailureMessage(result));
  }
  if (route.kind !== "registry")
    throw new Error("This host is no longer available.");
  const result = await updateHostVersionPolicyViaHttp(
    account.authnBaseUrl,
    bearerOf(account),
    hostId,
    input,
  );
  switch (result.kind) {
    case "ok":
      return result.result;
    case "not-found":
      throw new Error("This host is no longer available.");
    case "invalid":
      throw new Error("That update wasn't valid.");
    case "unauthorized":
      throw new Error("Sign in again to try that.");
    case "network-error":
      throw new Error("Couldn't reach Traycer to update this host.");
  }
}

/** Resolves true once the account has stored the change. */
export function usePolicyWrite(
  host: Pick<HostState, "hostId" | "route" | "refresh">,
): (input: UpdateHostVersionPolicyInput) => Promise<boolean> {
  const { account } = useSettings();
  const { patch, now } = useHostWork(host.hostId);
  return async (input) => {
    if (account === null || now().policy !== null) return false;
    patch({ policy: input });
    try {
      await writeVersionPolicy(account, host.route, host.hostId, input);
      await host.refresh().catch(() => undefined);
      return true;
    } catch (error) {
      toast({
        message:
          error instanceof Error ? error.message : "Couldn't update this host.",
        tone: "error",
      });
      return false;
    } finally {
      patch({ policy: null });
    }
  };
}

function runningLine(host: HostState): string {
  const sessions = host.status.data?.sessions ?? null;
  const names =
    sessions === null
      ? []
      : namedHostSessions(sessions).map((session) => session.name);
  if (names.length === 0) return "";
  const shown = names.slice(0, 5).join(", ");
  const more = names.length > 5 ? ` and ${names.length - 5} more` : "";
  return `\n\nRunning sessions: ${shown}${more}. Other sessions may also be interrupted.`;
}

/** Asks, then restarts the computer. Its own refusal while busy is the last word. */
export function useRestart(host: HostState): () => void {
  const { patch, now } = useHostWork(host.hostId);
  const armed = useRef<string | null>(null);
  const restart = async () => {
    const { remote } = host;
    if (remote === null || now().restart) return;
    // A repeat after a lost answer names the same restart, so it runs once.
    const transitionId = armed.current ?? newTransitionId();
    armed.current = transitionId;
    patch({ restart: true });
    try {
      const answer = await rpc(remote, "host.restart", { transitionId });
      armed.current = null;
      toast(
        answer.outcome === "busy"
          ? { message: busyRestartMessage(answer.verdict, false) }
          : { message: "Host restart requested", tone: "success" },
      );
    } catch (error) {
      sayFailed(error, "Couldn't restart this host.");
    } finally {
      patch({ restart: false });
      void host.live?.status.reread();
    }
  };
  return () =>
    ask({
      title: "Restart host?",
      message: `Restarting will stop in-progress agents, end any running terminal sessions, and cancel in-flight requests against this host.${runningLine(host)}`,
      action: "Restart host",
      leave: "Cancel",
      destructive: true,
      onConfirm: () => void restart(),
    });
}

/** Names the computer; null gives it its own name back. */
export function useRename(
  host: HostState,
): (customName: string | null) => Promise<boolean> {
  const { patch, now } = useHostWork(host.hostId);
  const fleet = useFleet();
  return async (customName) => {
    const { remote, live, identity } = host;
    if (remote === null || live === null || now().rename) return true;
    if (customName === (identity.data?.customName ?? null)) return true;
    patch({ rename: true });
    try {
      const next = await rpc(remote, "host.identity.set", { customName });
      await live.identity.reread();
      void fleet.hosts.reread();
      toast({ message: `Renamed to ${next.effectiveName}`, tone: "success" });
      return true;
    } catch (error) {
      sayFailed(error, "Couldn't rename this host.");
      return false;
    } finally {
      patch({ rename: false });
    }
  };
}

export async function removeFromAccount(account: AccountReads, hostId: string) {
  const result = await deregisterHostViaHttp(
    account.authnBaseUrl,
    bearerOf(account),
    hostId,
  );
  switch (result.kind) {
    // A computer already gone from the account is what was asked for.
    case "ok":
    case "not-found":
      return;
    case "revoked":
      throw new Error("This host was revoked and can't be removed this way.");
    case "unauthorized":
      throw new Error("Sign in again to try that.");
    case "network-error":
      throw new Error("Couldn't reach Traycer to remove this host.");
  }
}
