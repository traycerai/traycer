import type { Query, QueryClient } from "@tanstack/react-query";
import type {
  AuthEra,
  RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";

/** The part of the auth service a read of the sign-in service follows. */
export interface SignInEras {
  currentAuthEra(): AuthEra;
  getRequestContextProvider(): Pick<
    RequestContextProvider,
    "onChange" | "onBearerRotated" | "onSessionVerified"
  >;
}

/**
 * Every move of the person's sign-in a failed read may be asked again under: a
 * new sign-in or sign-out, a refresh of the same one, and its confirmation by
 * the account's servers.
 */
export function subscribeSignInMoved(
  auth: SignInEras,
  listener: () => void,
): () => void {
  const provider = auth.getRequestContextProvider();
  const subscriptions = [
    provider.onChange(() => listener()),
    provider.onBearerRotated(listener),
    provider.onSessionVerified(() => listener()),
  ];
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe();
  };
}

/**
 * Whether `userId`'s sign-in moved since `era` and is still theirs: a read
 * sent under `era` that did not get through is asked again under the new one.
 */
export function signInMovedSince(
  auth: Pick<SignInEras, "currentAuthEra">,
  era: AuthEra,
  userId: string | null,
): boolean {
  const live = auth.currentAuthEra();
  return (
    userId !== null &&
    live.identity === userId &&
    (live.identity !== era.identity ||
      live.credentialGeneration !== era.credentialGeneration)
  );
}

const SIGN_IN_READ_OF = "signInReadOf";
const FAILED_ANSWER = "signInReadFailedAnswer";

/**
 * The `meta` of a query that reads the sign-in service as `viewer`.
 * `failedAnswer` names an answer that is a failure held as data, or is `null`
 * when every failure throws.
 */
export function signInReadMeta<TData>(
  viewer: string | null,
  failedAnswer: ((answer: TData) => boolean) | null,
): Record<string, unknown> {
  return { [SIGN_IN_READ_OF]: viewer, [FAILED_ANSWER]: failedAnswer };
}

/**
 * A read of the sign-in service that failed is held until something asks
 * again, and one in flight when the sign-in moves answers for the sign-in it
 * was sent with. So on every move, each mounted read marked with
 * {@link signInReadMeta} for the person signed in now that failed, holds a
 * failure answer, or is in flight is read again under the new sign-in. A read
 * in flight is cancelled without a trace and sent again in the same turn, so
 * nobody else's sign-in can land between, and its awaiters follow the new read.
 */
export function subscribeSignInReadsReask(args: {
  readonly auth: SignInEras;
  readonly queryClient: QueryClient;
}): () => void {
  const { auth, queryClient } = args;
  return subscribeSignInMoved(auth, () => {
    const viewer = auth.currentAuthEra().identity;
    if (viewer === null) return;
    const picked = new Set(
      queryClient
        .getQueryCache()
        .findAll({ predicate: (query) => asksAgain(query, viewer) }),
    );
    if (picked.size === 0) return;
    const filter = { predicate: (query: Query) => picked.has(query) };
    void queryClient.cancelQueries(filter, { revert: false, silent: true });
    void queryClient.refetchQueries(filter, { cancelRefetch: false });
  });
}

function asksAgain(query: Query, viewer: string): boolean {
  const meta = query.meta;
  if (meta?.[SIGN_IN_READ_OF] !== viewer || !query.isActive()) return false;
  const { status, fetchStatus, data } = query.state;
  if (status === "error" || fetchStatus === "fetching") return true;
  const failedAnswer = meta[FAILED_ANSWER];
  return (
    isAnswerPredicate(failedAnswer) &&
    data !== undefined &&
    failedAnswer(data)
  );
}

/** Only {@link signInReadMeta} writes the slot, with the query's own data type. */
function isAnswerPredicate(
  value: unknown,
): value is (answer: unknown) => boolean {
  return typeof value === "function";
}
