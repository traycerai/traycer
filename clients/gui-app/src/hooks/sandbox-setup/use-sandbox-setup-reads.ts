import { useMemo } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  sandboxListQueryOptions,
  useSandboxRowSelect,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type Query,
} from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readSandboxSetupDecline,
  readSandboxSetupSettings,
  readSandboxSetupVersion,
  SandboxSetupAccountError,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";

/**
 * Whether an answer from the account service says setup is on. A setup
 * surface appears and reports a failed read only once one has.
 */
export function isSandboxSetupOn(
  answer: { readonly setup: { readonly enabled: boolean } } | null | undefined,
): boolean {
  return answer?.setup.enabled === true;
}

const SANDBOX_SETUP_POLL_MS = 5_000;
const SANDBOX_SETUP_BACKOFF_CAP_MS = 60_000;
/**
 * How often a held "off" answer is read again. Off is a state the switch
 * leaves, and nothing else tells a surface it did; this is the backoff cap,
 * so an off surface reads no more often than an on one.
 */
const SANDBOX_SETUP_OFF_POLL_MS = SANDBOX_SETUP_BACKOFF_CAP_MS;

/**
 * What a held answer asks of its read: `no-route` (this service has no setup)
 * stops it, `off` reads again at the off cadence, `poll` at the on cadence,
 * and `settled` waits for mount, focus or a setup write.
 */
type SetupAnswerStanding = "no-route" | "off" | "poll" | "settled";

/**
 * Each setup query's `errorUpdateCount` as of its last good fetch or its last
 * "Try again", so the interval can tell how many fetches have failed since.
 * The query's state keeps no such count, and every mount shares the one Query
 * object.
 */
const errorCountAtStreakStart = new WeakMap<object, number>();

/** The account service refused the request itself, not what it asked for. */
function isInvalidRequest(error: unknown): boolean {
  return error instanceof SandboxSetupAccountError && error.status === 400;
}

interface SetupReadOutcome {
  readonly state: { readonly data: unknown; readonly error: unknown };
}

/**
 * Whether a read has no answer because its request is invalid. Sent again, it
 * is refused again, so only "Try again" and a setup write send it. A read that
 * holds an answer sent a valid request, so a later 400 is a failure like any
 * other, and its surface says so only once more than one fetch has failed.
 */
function isRefusedRead({ state }: SetupReadOutcome): boolean {
  return state.data === undefined && isInvalidRequest(state.error);
}

/**
 * What sends an account read again besides its interval: the client's own
 * retry, except after a 400, and mount and window focus, except for a refused
 * read.
 */
function useAccountReadRepeats() {
  const queryClient = useQueryClient();
  const unlessRefused = (query: SetupReadOutcome) => !isRefusedRead(query);
  return {
    retry: (failureCount: number, error: Error) => {
      const retry = queryClient.getDefaultOptions().queries?.retry;
      return (
        !isInvalidRequest(error) &&
        typeof retry === "function" &&
        retry(failureCount, error)
      );
    },
    retryOnMount: unlessRefused,
    refetchOnWindowFocus: unlessRefused,
  };
}

/**
 * The interval of every setup read that polls, from the query's state alone.
 * A held answer whose `standing` is `no-route`: no interval, whatever the
 * last fetch did. A refused read: none. Any other failed last fetch, whether
 * or not an answer is held: 5 s, doubling for each further failed fetch in the
 * streak up to 60 s, so every such failure recovers on its own within a minute
 * of the service answering again. A good fetch or "Try again" ends the streak.
 * No answer yet: 5 s. Otherwise the held answer's standing decides: `off`
 * every 60 s, `poll` every 5 s, `settled` none. Mount and window focus read
 * again in every case but a refused read. A fetch is a request and, except
 * after a 400, the app's one query retry, so the error shows only after both
 * failed.
 */
function sandboxSetupReadInterval<Answer>(
  query: {
    readonly state: {
      readonly data: Answer | undefined;
      readonly error: unknown;
      readonly errorUpdateCount: number;
    };
  },
  standing: (answer: Answer) => SetupAnswerStanding,
): number | false {
  const { data, error, errorUpdateCount } = query.state;
  // An observer reads its interval on every update of the query, so a good
  // fetch is recorded before the next one can fail. Only a held answer marks
  // one: with none, a refetch clears `error` before it has answered. A count
  // of 0 is a query just made or reset, whose earlier streak is over.
  if (errorUpdateCount === 0) errorCountAtStreakStart.delete(query);
  else if (data !== undefined && error === null)
    errorCountAtStreakStart.set(query, errorUpdateCount);
  if (data !== undefined && standing(data) === "no-route") return false;
  if (isRefusedRead(query)) return false;
  if (error !== null) {
    // A failure raises the count past a streak's start, so a start not below it
    // was recorded before `Query.reset()` restarted the count: the streak then
    // counts from 0, and is never under 1.
    const recorded = errorCountAtStreakStart.get(query) ?? 0;
    const start = recorded < errorUpdateCount ? recorded : 0;
    return Math.min(
      SANDBOX_SETUP_POLL_MS * 2 ** (errorUpdateCount - start - 1),
      SANDBOX_SETUP_BACKOFF_CAP_MS,
    );
  }
  if (data === undefined) return SANDBOX_SETUP_POLL_MS;
  switch (standing(data)) {
    case "off":
      return SANDBOX_SETUP_OFF_POLL_MS;
    case "poll":
      return SANDBOX_SETUP_POLL_MS;
    case "no-route":
    case "settled":
      return false;
  }
}

/**
 * The standing of an answer that carries the switch: no answer is no such
 * route, and an answer of off is read again until it says on.
 */
function switchStanding<
  Answer extends { readonly setup: { readonly enabled: boolean } },
>(
  answer: Answer | null,
  whileOn: (answer: Answer) => "poll" | "settled",
): SetupAnswerStanding {
  if (answer === null) return "no-route";
  return isSandboxSetupOn(answer) ? whileOn(answer) : "off";
}

/**
 * Setup is a sandbox surface, so its reads run only while signed in: signed
 * out, nothing is read and no setup surface appears.
 *
 * With reads off the identity has no user, as when signed out, so every setup
 * key names a query with no answer: a disabled query keeps its cached data,
 * and an unverified session keeps its user id, so the account's own keys
 * would go on answering every surface that reads them.
 */
export function useSandboxSetupIdentity() {
  const auth = useHostBinding()?.auth ?? null;
  const accountUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const reads = useAuthStore((state) => state.status === "signed-in");
  return { auth, userId: reads ? accountUserId : null, reads };
}

export function useSandboxSetupSettings(target: SandboxSetupTarget | null) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  const repeats = useAccountReadRepeats();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.settings(auth, userId, target),
      meta: signInReadMeta(userId, null),
      queryFn: () =>
        auth === null || target === null
          ? null
          : readSandboxSetupSettings(auth.environmentCloud(), target),
      enabled: reads && auth !== null && userId !== null && target !== null,
      refetchInterval: (query) =>
        sandboxSetupReadInterval(query, (settings) =>
          switchStanding(settings, () => "poll"),
        ),
      ...repeats,
    }),
  );
}

export function useSandboxSetupBuilds(
  environmentId: string | null,
  enabled: boolean,
) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.builds(auth, userId, environmentId),
      meta: signInReadMeta(userId, null),
      queryFn: async () => {
        if (auth === null || environmentId === null) return null;
        const result = await auth.listSandboxSetupBuilds(environmentId);
        if (result.kind === "route-missing") return null;
        if (result.kind !== "ok")
          throw new Error("Could not load setup builds.");
        return result.value.builds;
      },
      enabled:
        reads &&
        auth !== null &&
        userId !== null &&
        environmentId !== null &&
        enabled,
      // A list is read again on the interval while Settings say on; "no such
      // route" (`null`) stops it, as it does for Settings.
      refetchInterval: (query) =>
        sandboxSetupReadInterval(query, (builds) => {
          if (builds === null) return "no-route";
          return enabled ? "poll" : "settled";
        }),
      refetchOnWindowFocus: true,
    }),
  );
}

/** Without an answer to keep, a further read clears the last one's error. */
function lastReadFailed({ state }: Query): boolean {
  return (
    state.error !== null ||
    (state.data === undefined && state.errorUpdateCount > 0)
  );
}

/**
 * Reads again, at once, everything of the setup whose last read failed, also
 * while such a read is waiting or running. It resolves once each has answered
 * or failed. The person's press is no part of the failure streak: the streak
 * starts over, so a press that fails never puts the next poll further off.
 */
export function useReadSandboxSetupAgain(
  environmentId: string | null,
): () => Promise<void> {
  const { userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  return () => {
    const filters = {
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
      type: "active",
      predicate: lastReadFailed,
    } as const;
    for (const query of queryClient.getQueryCache().findAll(filters))
      errorCountAtStreakStart.set(query, query.state.errorUpdateCount);
    return queryClient.refetchQueries(filters);
  };
}

interface SandboxSetupAnswer {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
}

/**
 * `unread` is no answer yet, and `idle` an answer with no setup to show.
 * `error` is a failed check after an answer said setup is on. It carries the
 * last answer (`last`), so a surface already showing it keeps it, with the
 * error beside it, until a later check answers.
 */
export type SandboxSetupData =
  | { readonly kind: "unread" }
  | { readonly kind: "idle" }
  | { readonly kind: "error"; readonly last: SandboxSetupAnswer | null }
  | ({ readonly kind: "active" } & SandboxSetupAnswer);

/** The answer a surface shows: the current one, or the last through a failure. */
export function shownSandboxSetupAnswer(
  data: SandboxSetupData,
): SandboxSetupAnswer | null {
  if (data.kind === "active") return data;
  return data.kind === "error" ? data.last : null;
}

export function useSandboxSetupData(
  target: SandboxSetupTarget | null,
): SandboxSetupData {
  const { data: settings, isError: settingsFailed } =
    useSandboxSetupSettings(target);
  const { data: builds, isError: buildsFailed } = useSandboxSetupBuilds(
    target?.environmentId ?? null,
    isSandboxSetupOn(settings),
  );
  return useMemo(() => {
    // Setup appears, and its read failures show, only once an answer said it
    // is on: a failure with no answer yet, or after "no such route" or "off",
    // cannot tell a person without setup from one with it.
    if (target === null || settings === undefined) return { kind: "unread" };
    if (settings === null || !isSandboxSetupOn(settings))
      return { kind: "idle" };
    const last = Array.isArray(builds) ? { target, settings, builds } : null;
    if (settingsFailed || buildsFailed) return { kind: "error", last };
    if (last === null)
      return { kind: builds === undefined ? "unread" : "idle" };
    return { kind: "active", ...last };
  }, [builds, buildsFailed, settings, settingsFailed, target]);
}

export function useSandboxSetupVersion(
  environmentId: string,
  versionId: string | null,
) {
  return useVersionRead(environmentId, versionId, null);
}

/**
 * Whether a version's answer is at the setup generation (`turnOnCount`) of the
 * Settings answer shown with it. While it is not, the version is read again on
 * the interval whatever its state, since a version nobody waits for is not
 * read again by itself. `null`, for Settings that are off, never agrees and
 * asks for no read.
 */
export function useSandboxSetupVersionAgrees(
  environmentId: string,
  versionId: string,
  turnOnCount: number | null,
): boolean {
  const { data } = useVersionRead(environmentId, versionId, turnOnCount);
  return data?.setup.turnOnCount === turnOnCount;
}

function useVersionRead(
  environmentId: string,
  versionId: string | null,
  settingsTurnOnCount: number | null,
) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  const repeats = useAccountReadRepeats();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.version(
        auth,
        userId,
        environmentId,
        versionId,
      ),
      meta: signInReadMeta(userId, null),
      queryFn: () =>
        auth === null || versionId === null
          ? null
          : readSandboxSetupVersion(
              auth.environmentCloud(),
              environmentId,
              versionId,
            ),
      enabled: reads && auth !== null && userId !== null && versionId !== null,
      // While on, an answer is read again on the interval only while the
      // version is still waiting (`ready` or `sent`) or is behind Settings.
      refetchInterval: (query) =>
        sandboxSetupReadInterval(query, (read) =>
          switchStanding(read, ({ setup, version }) =>
            version.state === "ready" ||
            version.state === "sent" ||
            (settingsTurnOnCount !== null &&
              setup.turnOnCount !== settingsTurnOnCount)
              ? "poll"
              : "settled",
          ),
        ),
      ...repeats,
    }),
  );
}

/**
 * The offer's decline read for one setup generation (`turnOnCount`): a
 * generation the Settings poll observes changing starts a new read, since a
 * reply about another generation says nothing about this one.
 */
export function useSandboxSetupDecline(
  target: SandboxSetupTarget,
  repository: SandboxSetupRepository,
  turnOnCount: number,
) {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  const repeats = useAccountReadRepeats();
  return useQuery(
    queryOptions({
      queryKey: sandboxSetupQueryKeys.offer(auth, userId, {
        target,
        repository,
        turnOnCount,
      }),
      meta: signInReadMeta(userId, null),
      queryFn: () =>
        auth === null
          ? null
          : readSandboxSetupDecline(
              auth.environmentCloud(),
              target.environmentId,
              repository,
            ),
      enabled: reads && auth !== null && userId !== null,
      // The offer is drawn only under Settings that said on, so a failed
      // read must recover on its own; once a read has answered, only mount,
      // focus and a setup write read it again.
      refetchInterval: (query) =>
        sandboxSetupReadInterval(query, () => "settled"),
      ...repeats,
    }),
  );
}

export function useChatSandboxTarget(
  hostId: string,
  visible: boolean,
): SandboxSetupTarget | null {
  const { auth, userId, reads } = useSandboxSetupIdentity();
  const select = useSandboxRowSelect(
    { auth, userId, active: reads && visible },
    "hostId",
    visible ? hostId : null,
  );
  const { data: sandbox } = useQuery({
    ...sandboxListQueryOptions(auth, userId, reads && visible),
    select,
  });
  const environmentId = sandbox?.environmentId ?? null;
  const os = sandbox?.os ?? null;
  // The tile re-renders on every streamed delta; the target keeps its
  // identity so the setup answer, and the transcript built from it, do too.
  return useMemo(
    () =>
      environmentId === null || os === null || os === "macos"
        ? null
        : { environmentId, os },
    [environmentId, os],
  );
}
