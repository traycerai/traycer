import type { Query, QueryClient } from "@tanstack/react-query";
import type {
  AuthEra,
  RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";

type SignInMoveSignals = Pick<
  RequestContextProvider,
  "onChange" | "onBearerRotated" | "onSessionVerified"
>;

/** The part of the auth service a read of the sign-in service follows. */
export interface SignInEras {
  currentAuthEra(): AuthEra;
  getRequestContextProvider(): SignInMoveSignals;
}

function onEveryMove(
  provider: SignInMoveSignals,
  listener: () => void,
): () => void {
  const subscriptions = [
    provider.onChange(() => listener()),
    provider.onBearerRotated(listener),
    provider.onSessionVerified(() => listener()),
  ];
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe();
  };
}

interface MovesSeen {
  count: number;
  /** Moves that changed whose sign-in it is. */
  switches: number;
  identity: string | null;
}

/** Moves of each sign-in, counted before any listener here hears one. */
const movesSeen = new WeakMap<SignInEras, MovesSeen>();

function movesOf(auth: SignInEras): MovesSeen {
  let moves = movesSeen.get(auth);
  if (moves === undefined) {
    const counted: MovesSeen = {
      count: 0,
      switches: 0,
      identity: auth.currentAuthEra().identity,
    };
    onEveryMove(auth.getRequestContextProvider(), () => {
      counted.count += 1;
      const identity = auth.currentAuthEra().identity;
      if (identity === counted.identity) return;
      counted.switches += 1;
      counted.identity = identity;
    });
    movesSeen.set(auth, counted);
    moves = counted;
  }
  return moves;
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
  movesOf(auth);
  return onEveryMove(auth.getRequestContextProvider(), listener);
}

/** Where the person's sign-in stood when a read was sent. */
export interface SignInMark {
  readonly identity: string | null;
  readonly moves: number;
  readonly switches: number;
}

export function markSignIn(auth: SignInEras): SignInMark {
  const moves = movesOf(auth);
  return {
    identity: auth.currentAuthEra().identity,
    moves: moves.count,
    switches: moves.switches,
  };
}

/**
 * Whether the sign-in was someone else's at any moment since `mark`: a read
 * sent then may have gone out with their bearer, so its answer is nobody's.
 */
export function signInSwitchedSince(
  auth: SignInEras,
  mark: SignInMark,
): boolean {
  return (
    movesOf(auth).switches !== mark.switches ||
    auth.currentAuthEra().identity !== mark.identity
  );
}

/**
 * Whether the sign-in moved at all since `mark` and is now `userId`'s: a read
 * sent at `mark` that did not get through is asked again under the new one.
 */
export function signInMovedSince(
  auth: SignInEras,
  mark: SignInMark,
  userId: string | null,
): boolean {
  return (
    userId !== null &&
    auth.currentAuthEra().identity === userId &&
    movesOf(auth).count !== mark.moves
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
 * again. So each mounted read marked with {@link signInReadMeta} for the
 * person signed in now is read again when it holds a failure and the sign-in
 * moves, or when it ends in a failure and the sign-in moved after it was sent.
 * A read in flight is never cancelled: whatever it spends, a refresh of the
 * sign-in included, it finishes.
 */
export function subscribeSignInReadsReask(args: {
  readonly auth: SignInEras;
  readonly queryClient: QueryClient;
}): () => void {
  const { auth, queryClient } = args;
  const cache = queryClient.getQueryCache();
  const sentAt = new WeakMap<Query, SignInMark>();
  const askAgain = (queries: readonly Query[]): void => {
    if (queries.length === 0) return;
    const picked = new Set(queries);
    void queryClient.refetchQueries(
      { predicate: (query) => picked.has(query) },
      { cancelRefetch: false },
    );
  };
  // Cache events are delivered as they happen, so a read's mark is taken
  // before its query function runs.
  const stopReads = cache.subscribe((event) => {
    if (event.type !== "updated") return;
    const { action } = event;
    const query = cache.get(event.query.queryHash);
    if (query === undefined || !isSignInRead(query)) return;
    if (action.type === "fetch") {
      sentAt.set(query, markSignIn(auth));
      return;
    }
    if (action.type !== "error" && action.type !== "success") return;
    // A write of the query's data is not the end of the read in flight.
    if (action.type === "success" && action.manual === true) return;
    const mark = sentAt.get(query);
    sentAt.delete(query);
    const viewer = auth.currentAuthEra().identity;
    if (
      mark !== undefined &&
      viewer !== null &&
      holdsFailure(query, viewer) &&
      signInMovedSince(auth, mark, viewer)
    )
      askAgain([query]);
  });
  const stopMoves = subscribeSignInMoved(auth, () => {
    const viewer = auth.currentAuthEra().identity;
    if (viewer === null) return;
    askAgain(
      cache.findAll({
        predicate: (query) =>
          query.state.fetchStatus === "idle" && holdsFailure(query, viewer),
      }),
    );
  });
  return () => {
    stopReads();
    stopMoves();
  };
}

function isSignInRead(query: Query): boolean {
  return query.meta?.[SIGN_IN_READ_OF] !== undefined;
}

function holdsFailure(query: Query, viewer: string): boolean {
  const meta = query.meta;
  if (meta?.[SIGN_IN_READ_OF] !== viewer || !query.isActive()) return false;
  const { status, data } = query.state;
  if (status === "error") return true;
  const failedAnswer = meta[FAILED_ANSWER];
  return (
    isAnswerPredicate(failedAnswer) && data !== undefined && failedAnswer(data)
  );
}

/** Only {@link signInReadMeta} writes the slot, with the query's own data type. */
function isAnswerPredicate(
  value: unknown,
): value is (answer: unknown) => boolean {
  return typeof value === "function";
}
