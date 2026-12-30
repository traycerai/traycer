import { useQueryClient } from "@tanstack/react-query";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import { ringHoldsFor } from "@/hooks/host/use-cloud-recovery-ring";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { useEffect, useRef } from "react";
import { useSignInLifetimeWhile } from "@/hooks/auth/use-verified-session";
import { authLifetime, signInLifetimeKey } from "@/lib/auth/sign-in-lifetime";
import { useHostBinding } from "@/lib/host";
import { waitingSends, type SendObservation } from "@/lib/host/send-interest";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The send owns its discovery opportunity and deadline, not each row projection. */
export function useSendInterest(input: {
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly sendId: string | null;
  readonly observation: SendObservation;
}): void {
  const { hostId, userId, sendId, observation } = input;
  const binding = useHostBinding();
  const signIn = useSignInLifetimeWhile(hostId !== null);
  const observe = useRef<((state: SendObservation) => void) | null>(null);
  useEffect(() => {
    if (!binding || !hostId || !userId || !sendId || !signIn) return;
    const { directory, auth } = binding;
    const current = () =>
      useAuthStore.getState().profile?.userId === userId &&
      auth.chosenSignIn().userId === userId &&
      signInLifetimeKey(auth) === signIn;
    if (!current()) return;
    const hold = waitingSends(directory).hold(directory, {
      userId,
      hostId,
      current,
    });
    observe.current = hold.observe;
    return () => {
      observe.current = null;
      hold.release();
    };
  }, [binding, hostId, userId, sendId, signIn]);
  useEffect(() => {
    observe.current?.(observation);
  }, [observation, binding, hostId, userId, sendId, signIn]);
}

/** A pending row read may listen on an established session, never start a dial of its own. */
export function useWaitingRowDoorbell(
  hostId: string | null,
  userId: string | null,
): void {
  const binding = useHostBinding();
  const client = useQueryClient();
  useEffect(() => {
    if (
      !binding ||
      !hostId ||
      !userId ||
      binding.auth.chosenSignIn().userId !== userId
    )
      return;
    let release: (() => void) | null = null;
    const drop = () => {
      release?.();
      release = null;
    };
    const lifetime = authLifetime(binding.auth, drop);
    if (lifetime.ended) return;
    const sync = () => {
      if (
        lifetime.ended ||
        !isDocumentVisible() ||
        !hasReadyRemoteSession(hostId)
      )
        return drop();
      // The runner watches rings from before its read, even when another
      // consumer already holds the doorbell.
      release ??= ringHoldsFor(client).hold(hostId, () => {});
    };
    const offSession = subscribeRemoteSessionReadiness(sync);
    const offVisibility = subscribeDocumentVisibility(sync);
    sync();
    return () => {
      offSession();
      offVisibility();
      lifetime.dispose();
      drop();
    };
  }, [binding, client, hostId, userId]);
}
