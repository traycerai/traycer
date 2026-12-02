import type { SignInRetirementKey } from "@traycer-clients/shared/auth/account-retirement";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/** The bearer this window holds and its account, `null` for neither. */
export interface VoiceSignInSession {
  readonly token: string | null;
  readonly userId: string | null;
}

/**
 * Asks main which sign-in each bearer this window holds belongs to, and
 * hands the answer to the voice store, so a call's line is judged by its
 * sign-in rather than its account. Two sign-ins of one account look the same
 * here once a read fault has hidden the sign-out between them, whichever
 * order its receipt reaches this window in.
 *
 * A new bearer of another account, or one after none, holds the line until
 * main answers. A rotation of the held account keeps what is drawn while it
 * is asked: it is the same sign-in unless main says otherwise. Only the
 * answer for the newest bearer is taken.
 */
export function startVoiceSignInKeys(options: {
  readonly read: (token: string) => Promise<SignInRetirementKey | null>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly current: () => VoiceSignInSession;
}): () => void {
  let held: VoiceSignInSession = { token: null, userId: null };
  let reads = 0;
  let stopped = false;
  const voice = useVoiceSessionStore.getState;
  const observe = (): void => {
    const next = options.current();
    if (next.token === held.token && next.userId === held.userId) return;
    const rotation =
      held.token !== null && next.token !== null && held.userId === next.userId;
    held = next;
    reads += 1;
    const read = reads;
    if (!rotation) voice().holdSignInKey();
    const token = next.token;
    if (token === null) return;
    void options
      .read(token)
      .catch(() => null)
      .then((key) => {
        if (!stopped && read === reads) voice().settleSignInKey(key);
      });
  };
  voice().holdSignInKey();
  const unsubscribe = options.subscribe(observe);
  observe();
  return () => {
    stopped = true;
    unsubscribe();
    voice().unkeySignIn();
  };
}
