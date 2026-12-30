import { useQueryClient } from "@tanstack/react-query";
import { holdConnectedDoorbell } from "@/lib/host/connected-doorbell";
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
    // The runner watches from before its first read, including rings
    // from a doorbell that another holder already has open.
    release = holdConnectedDoorbell(client, hostId, () => {});
    return () => {
      lifetime.dispose();
      drop();
    };
  }, [binding, client, hostId, userId]);
}
