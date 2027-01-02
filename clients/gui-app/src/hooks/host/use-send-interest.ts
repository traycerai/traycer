import { useEffect, useRef } from "react";
import { useSignInLifetimeWhile } from "@/hooks/auth/use-verified-session";
import { signInLifetimeKey } from "@/lib/auth/sign-in-lifetime";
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
      sendId,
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
