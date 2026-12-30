import { useEffect, useRef } from "react";
import { useSignInLifetimeWhile } from "@/hooks/auth/use-verified-session";
import { signInLifetimeKey } from "@/lib/auth/sign-in-lifetime";
import { useHostBinding } from "@/lib/host";
import { waitingSends } from "@/lib/host/send-interest";
import { useAuthStore } from "@/stores/auth/auth-store";

export function useSendInterest(
  hostId: string | null,
  userId: string | null,
  arriving: boolean,
): void {
  const binding = useHostBinding();
  const signIn = useSignInLifetimeWhile(hostId !== null);
  const arrival = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!binding || !hostId || !userId || !signIn) return;
    const { directory, auth } = binding;
    const current = () =>
      useAuthStore.getState().profile?.userId === userId &&
      signInLifetimeKey(auth) === signIn;
    if (!current()) return;
    const hold = waitingSends(directory).hold(directory, {
      userId,
      hostId,
      current,
    });
    arrival.current = hold.arrival;
    return () => {
      arrival.current = null;
      hold.release();
    };
  }, [binding, hostId, userId, signIn]);
  useEffect(() => {
    if (arriving) arrival.current?.();
  }, [arriving, binding, hostId, userId, signIn]);
}
