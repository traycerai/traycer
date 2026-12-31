import { requestAuthRefresh } from "../refresh-request";
import { generateCodeVerifier } from "../pkce";
import type { WebSession } from "./record";
import {
  isEndedByPerson,
  readWebSessionRecord,
  subscribeWebSession,
  withWebSessionRecord,
} from "./slot";

export type WebSessionRotation =
  | { readonly kind: "rotated"; readonly session: WebSession }
  /** The slot no longer holds the expected pair. Adopt what it holds. */
  | { readonly kind: "changed"; readonly session: WebSession | null }
  /** The server refused the pair, and the slot is now empty. */
  | { readonly kind: "ended" }
  /** No verdict. The pair and its retry code stay for the next attempt. */
  | { readonly kind: "retry" };

/**
 * One refresh attempt, under the lock from the first read to the last write, so
 * two tabs never spend one refresh token. The retry code is saved before the
 * request and cleared only with the new pair, so an attempt whose answer was
 * lost, even with its whole tab, is sent again as the same attempt. Back off
 * between attempts outside this call: a sign-out must not wait for one. Another
 * tab's sign-out ends an attempt under way, so it does not wait for that either.
 */
export function rotateWebSessionOnce(args: {
  readonly authnBaseUrl: string;
  readonly isExpected: (session: WebSession) => boolean;
}): Promise<WebSessionRotation> {
  return withWebSessionRecord(
    async (record, publish): Promise<WebSessionRotation> => {
      const session = record.session;
      if (session === null || !args.isExpected(session)) {
        return { kind: "changed", session };
      }
      // 43 characters: the only shape authn accepts.
      const rotationCode = session.rotationCode ?? generateCodeVerifier();
      if (session.rotationCode === null) {
        publish({ ...record, session: { ...session, rotationCode } });
      }
      const signedOut = new AbortController();
      const stopListening = subscribeWebSession(() => {
        if (isEndedByPerson(session)) signedOut.abort();
      });
      const answer = await requestAuthRefresh({
        authnBaseUrl: args.authnBaseUrl,
        token: session.token,
        refreshToken: session.refreshToken,
        rotationCode,
        clientKind: "web",
        signal: signedOut.signal,
      }).finally(stopListening);
      // A sign-out and clearing the site's data take no lock, and an old answer
      // must not bring back a sign-in that is gone.
      const held = readWebSessionRecord().session;
      if (held?.token !== session.token) {
        return { kind: "changed", session: held };
      }
      if (answer.kind === "network-error" || answer.kind === "unreadable") {
        return { kind: "retry" };
      }
      if (answer.kind === "rejected") {
        // A dead pair left in the slot sends the sign-in page straight back to
        // the app, and the app back to sign-in.
        publish({ v: 1, session: null });
        return { kind: "ended" };
      }
      const next: WebSession = {
        ...session,
        token: answer.token,
        refreshToken: answer.refreshToken,
        savedAt: new Date().toISOString(),
        rotationCode: null,
      };
      publish({ ...record, session: next });
      return { kind: "rotated", session: next };
    },
  );
}
