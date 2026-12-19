import { useCallback, useEffect, useRef, useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostMethodVersionUnsatisfiedError,
  negotiatedVersionMeetsRequirement,
  type RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentMovePersonalProfile,
  EnvironmentMoveProfileSignInChoice,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentMoveProfileResult } from "@traycer/protocol/host/environment-schemas";
import {
  personalLeaveAddress,
  type PersonalLeaveAccountState,
  type PersonalLeaveAccountStates,
} from "./personal-leave-model";
import { useCachedProvidersList } from "@/hooks/providers/use-cached-providers-list";
import { useProvidersCancelLoginForClient } from "@/hooks/providers/use-providers-cancel-login-mutation";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  useHostNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";

const PREVIEW = {
  method: "environment.move.stopPreview",
  version: { major: 1, minor: 3 },
};
const STOP = {
  method: "environment.move.stop",
  version: { major: 1, minor: 2 },
};
const START = {
  method: "providers.startLogin",
  version: { major: 1, minor: 5 },
};
const AWAIT = {
  method: "providers.awaitLogin",
  version: { major: 2, minor: 4 },
};

function supports(
  version: NegotiatedMethodVersion,
  floor: RequiredHostMethodVersion,
): boolean {
  return (
    version !== false &&
    negotiatedVersionMeetsRequirement(version ?? undefined, floor)
  );
}

export function requirePersonalLeaveSupport(
  client: HostClient<HostRpcRegistry> | null,
): void {
  const hostId = client?.getActiveHostId() ?? null;
  for (const floor of [PREVIEW, STOP, START, AWAIT]) {
    const negotiated = readHostMethodSchemaVersion(hostId, floor.method);
    if (negotiatedVersionMeetsRequirement(negotiated ?? undefined, floor))
      continue;
    throw new HostMethodVersionUnsatisfiedError({
      requirement: floor,
      negotiated: negotiated ?? undefined,
      requestId: "",
      method: "environment.move.stopPreview",
      hostId: hostId ?? "",
    });
  }
}

export function usePersonalLeaveSupport(
  client: HostClient<HostRpcRegistry> | null,
): boolean {
  const preview = useHostNegotiatedMethodVersion(
    client,
    "environment.move.stopPreview",
  );
  const stop = useHostNegotiatedMethodVersion(client, "environment.move.stop");
  const start = useHostNegotiatedMethodVersion(client, "providers.startLogin");
  const awaitLogin = useHostNegotiatedMethodVersion(
    client,
    "providers.awaitLogin",
  );
  return (
    supports(preview, PREVIEW) &&
    supports(stop, STOP) &&
    supports(start, START) &&
    supports(awaitLogin, AWAIT)
  );
}

export function usePersonalLeaveProviders(
  client: HostClient<HostRpcRegistry> | null,
  enabled: boolean,
) {
  const source = enabled ? client : null;
  const list = useCachedProvidersList(source);
  const query = useHostQuery<HostRpcRegistry, "providers.list">({
    cacheKeyIdentity: undefined,
    client: source,
    method: "providers.list",
    params: { native: null },
    options: {
      // Only an explicit Retry asks again after a failed metadata read.
      enabled: (entry) =>
        enabled && entry.state.data === undefined && entry.state.error === null,
      subscribed: enabled,
      notifyOnChangeProps: "all",
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      staleTime: Infinity,
    },
  });
  return { list, query };
}

interface HeldSignIn {
  readonly userId: string | null;
  readonly providerId: EnvironmentMovePersonalProfile["providerId"];
  readonly holderId: string;
}

export function usePersonalLeaveAccounts(
  client: HostClient<HostRpcRegistry> | null,
) {
  const [states, setStates] = useState<PersonalLeaveAccountStates>(
    () => new Map(),
  );
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const cancel = useProvidersCancelLoginForClient(client);
  // This sheet's own claims on its staged admissions, by folder. Another
  // window can hold the same admission, so a claim is released by its holder
  // alone: the host ends the admission only once no holder is left.
  const held = useRef(new Map<string, HeldSignIn>());
  const cancelHeld = cancel.mutateAsync;
  const release = useCallback(
    (signIn: HeldSignIn): void => {
      // Cleanup can run after the client has switched to another account.
      const currentUser =
        useAuthStore.getState().contextMetadata?.userId ?? null;
      if (currentUser !== signIn.userId) return;
      void cancelHeld({
        providerId: signIn.providerId,
        profileId: null,
        holderId: signIn.holderId,
      }).catch(() => {});
    },
    [cancelHeld],
  );
  useEffect(() => {
    const signIns = held.current;
    return () => {
      for (const signIn of signIns.values()) release(signIn);
      signIns.clear();
    };
  }, [release]);
  const change = (
    row: EnvironmentMovePersonalProfile,
    state: PersonalLeaveAccountState | null,
  ): void => {
    const address = personalLeaveAddress(row);
    if (state?.kind === "signed-in" && state.holderId !== null)
      held.current.set(address, {
        userId,
        providerId: row.providerId,
        holderId: state.holderId,
      });
    setStates((current) => {
      const next = new Map(current);
      if (state === null) next.delete(address);
      else next.set(address, state);
      return next;
    });
  };
  return {
    states,
    change,
    /**
     * Once Confirm is pressed the request owns the submitted claims.
     * Dismissing the review can release only its remaining claims. A
     * refusal returns the submitted ones to a live review, or releases
     * them if the review has gone. A lost reply leaves them with the host.
     */
    takeSubmitted: (choices: readonly EnvironmentMoveProfileSignInChoice[]) => {
      const submitted = new Map<string, HeldSignIn>();
      for (const choice of choices) {
        if (choice.signIn.kind !== "signed-in") continue;
        const address = personalLeaveAddress(choice);
        const claim = held.current.get(address);
        if (claim === undefined) continue;
        held.current.delete(address);
        submitted.set(address, claim);
      }
      return (restore: boolean): void => {
        for (const [address, claim] of submitted) {
          if (restore && !held.current.has(address))
            held.current.set(address, claim);
          else release(claim);
        }
        submitted.clear();
      };
    },
    /**
     * Puts each row whose staged sign-in the host reported stale back on Sign
     * in / Skip and releases this sheet's claim on it. A stale handle can
     * still be a live admission holding staged credentials, which a later
     * Sign in for the folder would attach to; another window's claim keeps it.
     */
    releaseStale: (
      stale: readonly {
        readonly providerId: EnvironmentMovePersonalProfile["providerId"];
        readonly profileId: string;
        readonly admissionId: string;
      }[],
    ): void => {
      const matched = new Map<string, string>();
      for (const entry of stale) {
        const address = personalLeaveAddress(entry);
        const state = states.get(address);
        if (
          state?.kind !== "signed-in" ||
          state.admissionId !== entry.admissionId
        )
          continue;
        const signIn = held.current.get(address);
        if (signIn !== undefined) release(signIn);
        held.current.delete(address);
        matched.set(address, entry.admissionId);
      }
      setStates((current) => {
        const next = new Map(current);
        for (const [address, admissionId] of matched) {
          const state = current.get(address);
          if (state?.kind === "signed-in" && state.admissionId === admissionId)
            next.delete(address);
        }
        return next;
      });
    },
    /**
     * Hands each staged sign-in to the Stop's result for its folder. One the
     * Stop used is the host's now; one it did not use (`skipped`, or no
     * result) is released.
     */
    settle: (results: readonly EnvironmentMoveProfileResult[]): void => {
      for (const [address, signIn] of held.current) {
        const result = results.find(
          (entry) => personalLeaveAddress(entry) === address,
        );
        if (result === undefined || result.signIn === "skipped")
          release(signIn);
      }
      held.current.clear();
    },
    /**
     * Hands every staged sign-in to a Stop that went through without its
     * answer. With no result per folder none is released: releasing a claim
     * the Stop took would end its install.
     */
    committed: (): void => {
      held.current.clear();
    },
  };
}

export function personalLeaveSignIns(
  rows: readonly EnvironmentMovePersonalProfile[],
  states: PersonalLeaveAccountStates,
): EnvironmentMoveProfileSignInChoice[] {
  return rows
    .filter((row) => row.signIn === "offered")
    .map((row) => ({
      providerId: row.providerId,
      profileId: row.profileId,
      signIn: signInChoiceOf(states.get(personalLeaveAddress(row))),
    }));
}

/** Only a pressed Skip is `skip`; a row nobody answered is `untouched`. */
function signInChoiceOf(
  state: PersonalLeaveAccountState | undefined,
): EnvironmentMoveProfileSignInChoice["signIn"] {
  if (state?.kind === "signed-in")
    return { kind: "signed-in", admissionId: state.admissionId };
  if (state?.kind === "skip") return { kind: "skip" };
  return { kind: "untouched" };
}
