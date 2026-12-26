import { useEffect } from "react";
import {
  matchQuery,
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  decodeBase64,
  utf8Text,
} from "@traycer-clients/shared/cloud-chat/bytes";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { useHostBinding } from "@/lib/host";
import { isSkillListOf, skillStoreQueryKeys } from "@/lib/query-keys";
import {
  SINCE_SEEN,
  type SkillActivitySince,
} from "@/lib/skill-store/skill-activity";
import {
  deletedSkillsSchema,
  skillActivitySchema,
  skillFilesSchema,
  skillHistorySchema,
  skillListSchema,
  skillRepositoriesSchema,
  skillVersionSchema,
  type DeletedSkill,
  type SkillActivity,
  type SkillFiles,
  type SkillHistory,
  type SkillList,
  type SkillRepository,
  type SkillVersion,
} from "@/lib/skill-store/skill-store-answers";
import {
  readSkillStore,
  SkillStoreNotAdmittedError,
  SkillStoreUnreachableError,
  type SkillStoreAuth,
} from "@/lib/skill-store/skill-store-call";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/** The person signed in, and the service that sends as them. */
export interface SkillStoreViewer {
  readonly auth: AuthService | null;
  readonly userId: string | null;
}

export function useSkillStoreViewer(): SkillStoreViewer {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore(signedInUserId);
  return { auth, userId };
}

/**
 * How fresh a read is kept.
 * - `changing`: the list, Deleted, a history change under the person, so each
 *   is read again whenever it is shown, when the window regains focus
 *   ({@link useRereadSkillStoreOnFocus}) and, on the Skills page, every round
 *   ({@link useRereadSkillStoreEachRound}).
 * - `opened`: a version changes only while it waits, but which of its places
 *   and names this person may see can at any time, so it is read again each
 *   time a dialog shows it.
 * - `fixed`: a file's text never changes under its fingerprint.
 */
type SkillStoreFreshness = "changing" | "opened" | "fixed";

/** One read of the store. */
interface SkillStoreRead<T> {
  readonly keyFor: (userId: string | null) => QueryKey;
  /** Null while there is nothing to read. */
  readonly read: ((auth: SkillStoreAuth, userId: string) => Promise<T>) | null;
  readonly freshness: SkillStoreFreshness;
  /**
   * An answer stored as data that is still a failure, so a sign-in move asks
   * again; null when every failure throws.
   */
  readonly failedAnswer: ((answer: T) => boolean) | null;
}

function skillStoreReadOptions<T>(
  { auth, userId }: SkillStoreViewer,
  { keyFor, read, freshness, failedAnswer }: SkillStoreRead<T>,
) {
  // `auth` only sends as the person the key already names, and `read` reads
  // what the rest of the key names. The user id goes with the call so a
  // retry of this query cannot leave as whoever is signed in now.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    queryKey: keyFor(userId),
    meta: signInReadMeta(userId, failedAnswer),
    queryFn: () => {
      if (auth === null || userId === null || read === null) throw new Error();
      return read(auth, userId);
    },
    enabled: auth !== null && userId !== null && read !== null,
    staleTime: freshness === "changing" ? 0 : Number.POSITIVE_INFINITY,
    refetchOnMount: freshness === "opened" ? "always" : true,
    refetchOnWindowFocus: freshness === "changing",
  });
}

/** A {@link SkillStoreRead} as the person signed in. */
function useSkillStoreRead<T>(
  keyFor: SkillStoreRead<T>["keyFor"],
  read: SkillStoreRead<T>["read"],
  freshness: SkillStoreFreshness,
  failedAnswer: SkillStoreRead<T>["failedAnswer"],
): UseQueryResult<T> {
  return useQuery(
    skillStoreReadOptions(useSkillStoreViewer(), {
      keyFor,
      read,
      freshness,
      failedAnswer,
    }),
  );
}

/**
 * Reads the list, Deleted and History again when the window gains focus, so a
 * change made elsewhere shows without a reload. The window's own focus event:
 * TanStack's focus manager never fires in the desktop shell. The page and the
 * sidebar's count both listen, and the second joins the read the first began.
 */
export function useRereadSkillStoreOnFocus(environmentId: string | null): void {
  const { userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (environmentId === null) return undefined;
    const listener = (): void => {
      rereadSkillStore(queryClient, userId, environmentId);
    };
    window.addEventListener("focus", listener);
    return () => {
      window.removeEventListener("focus", listener);
    };
  }, [environmentId, queryClient, userId]);
}

/** How often what changes in the store is read again: a round of the bell, and the Skills page while it is on screen. */
export const SKILL_STORE_ROUND_MS = 3 * 60 * 1000;

/**
 * Reads the same again every round while the page that calls it is on screen,
 * since a repository's update and another person's change reach nobody by
 * themselves.
 */
export function useRereadSkillStoreEachRound(environmentId: string): void {
  const { userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      startVisibleInterval({
        tick: () => rereadSkillStore(queryClient, userId, environmentId),
        intervalMs: SKILL_STORE_ROUND_MS,
        fireOnShow: true,
      }),
    [environmentId, queryClient, userId],
  );
}

function rereadSkillStore(
  queryClient: QueryClient,
  userId: string | null,
  environmentId: string,
): void {
  void queryClient.invalidateQueries(
    { queryKey: skillStoreQueryKeys.changing(userId, environmentId) },
    { cancelRefetch: false },
  );
}

/**
 * The page's one read: its rows, what waits for approval, the sidebar's
 * count and every control's on or off. `environmentId` is null while the
 * sidebar has not resolved it. `null` data: the store refused this person
 * the environment ({@link SkillListAnswer}).
 */
export function useSkillListQuery(
  environmentId: string | null,
): UseQueryResult<SkillListAnswer> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.list(userId, environmentId),
    environmentId === null
      ? null
      : (auth, userId) => readSkillList(auth, userId, environmentId),
    "changing",
    refusedList,
  );
}

/**
 * A list as the store answered it, or `null` when it refused the person the
 * environment: they left the team or were removed. The refusal replaces the
 * list it held, as History's does, so no retry or later outage brings the
 * old list back; only a list read that succeeds does. Any other failure
 * throws and leaves what was read before.
 */
export type SkillListAnswer = SkillList | null;

function refusedList(answer: SkillListAnswer): boolean {
  return answer === null;
}

async function readSkillList(
  auth: SkillStoreAuth,
  userId: string,
  environmentId: string,
): Promise<SkillListAnswer> {
  try {
    return await readSkillStore(
      { auth, environmentId, userId },
      "list",
      {},
      skillListSchema,
    );
  } catch (error) {
    if (error instanceof SkillStoreNotAdmittedError) return null;
    throw error;
  }
}

/**
 * The page's list read as the bell shares it: the same entry and the same
 * answer, so a read by either is the other's. It sets no freshness of its
 * own: the page keeps its list current while it is shown, and the bell reads
 * in rounds (`useSkillReviewReader`).
 */
export function skillListQueryOptions(
  auth: SkillStoreAuth | null,
  userId: string | null,
  environmentId: string,
) {
  // `auth` only sends as the person the key already names.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    queryKey: skillStoreQueryKeys.list(userId, environmentId),
    meta: signInReadMeta(userId, refusedList),
    queryFn: () => {
      if (auth === null || userId === null) throw new Error();
      return readSkillList(auth, userId, environmentId);
    },
  });
}

/**
 * An activity read as the store answered it, or `null` when it refused the
 * person the environment, which replaces what it held as a list's refusal does.
 */
export type SkillActivityAnswer = SkillActivity | null;

function refusedActivity(answer: SkillActivityAnswer): boolean {
  return answer === null;
}

async function readSkillActivity(
  auth: SkillStoreAuth,
  userId: string,
  environmentId: string,
  since: SkillActivitySince,
): Promise<SkillActivityAnswer> {
  try {
    return await readSkillStore(
      { auth, environmentId, userId },
      "activity",
      { since },
      skillActivitySchema,
    );
  } catch (error) {
    if (error instanceof SkillStoreNotAdmittedError) return null;
    throw error;
  }
}

/** What changed in the environment after `since`, kept current while shown. */
export function useSkillActivityQuery(
  environmentId: string,
  since: SkillActivitySince,
): UseQueryResult<SkillActivityAnswer> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.activity(userId, environmentId, since),
    (auth, userId) => readSkillActivity(auth, userId, environmentId, since),
    "changing",
    refusedActivity,
  );
}

/**
 * What changed after the person's seen moment, as the bell's rounds and the
 * Skills page share it: the same entry, so a read by either is the other's.
 * Like the list's, it sets no freshness of its own.
 */
export function skillActivitySeenQueryOptions(
  auth: SkillStoreAuth | null,
  userId: string | null,
  environmentId: string,
) {
  // `auth` only sends as the person the key already names.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    queryKey: skillStoreQueryKeys.activity(userId, environmentId, SINCE_SEEN),
    meta: signInReadMeta(userId, refusedActivity),
    queryFn: () => {
      if (auth === null || userId === null) throw new Error();
      return readSkillActivity(auth, userId, environmentId, SINCE_SEEN);
    },
  });
}

/**
 * A change the app makes to the person's lists before any read shows it: a
 * decision's settled versions leaving them.
 */
type LocalListChange = (
  list: SkillListAnswer | undefined,
) => SkillListAnswer | undefined;

/** The Review confirmations on their way, each told of every local change made while it is out. */
const confirmationsOut = new Set<
  (changedFor: string | null, change: LocalListChange) => void
>();

/**
 * Makes `change` in every list the person holds, and in the answer of each
 * Review confirmation still on its way (`useConfirmedSkillList`): that
 * answer may have been read before the store had the change, and must not
 * bring back what it took out.
 */
export function changeSkillListsLocally(
  queryClient: QueryClient,
  userId: string | null,
  change: LocalListChange,
): void {
  queryClient.setQueriesData<SkillListAnswer>(
    { predicate: (query) => isSkillListOf(userId, query.queryKey) },
    change,
  );
  for (const takeChange of confirmationsOut) takeChange(userId, change);
}

/**
 * The list a Review press (`reviewId`) is confirmed against.
 *
 * The press reads the list itself, under a key of its own rather than the
 * shared entry: no read already on its way can answer for it, no write's
 * refresh can drop it, and the same press asked twice joins its own read.
 *
 * While `stillAsked()` holds when it answers, the answer, a list or the
 * store's refusal, replaces the shared list, unless a read sent after the
 * press has reached it: that read is newer, and stays. A shared read sent
 * before the press is older, whenever it lands; one still on its way is
 * dropped, so it cannot land over the answer. The app's own changes are not
 * reads: one made while the answer was out is made in the answer too
 * (`changeSkillListsLocally`), and the answer still replaces the list.
 *
 * Resolves with the shared list as it then stands, or `undefined` when the
 * press's read failed or is no longer asked.
 */
export function useConfirmedSkillList(
  environmentId: string,
): (
  reviewId: number,
  stillAsked: () => boolean,
) => Promise<SkillListAnswer | undefined> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return async (reviewId, stillAsked) => {
    if (auth === null || userId === null) return undefined;
    const sharedKey = skillStoreQueryKeys.list(userId, environmentId);
    const queryCache = queryClient.getQueryCache();
    // Each read of a query has a promise of its own, so the one current at
    // the press tells a read sent before it from every read sent after.
    const readAtPress = queryCache.find({
      queryKey: sharedKey,
      exact: true,
    })?.promise;
    let newerLanded = false;
    // Read through a call: a cache event sets it while the read is out.
    const newerSincePress = (): boolean => newerLanded;
    const stopWatching = queryCache.subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        event.action.manual !== true &&
        event.query.promise !== readAtPress &&
        matchQuery({ queryKey: sharedKey, exact: true }, event.query)
      )
        newerLanded = true;
    });
    const localChanges: LocalListChange[] = [];
    const takeLocalChange = (
      changedFor: string | null,
      change: LocalListChange,
    ): void => {
      if (changedFor === userId) localChanges.push(change);
    };
    confirmationsOut.add(takeLocalChange);
    try {
      const answer = await queryClient
        .fetchQuery(
          // `auth` only sends as the person the key already names.
          // eslint-disable-next-line @tanstack/query/exhaustive-deps
          queryOptions({
            queryKey: skillStoreQueryKeys.reviewConfirmation(
              userId,
              environmentId,
              reviewId,
            ),
            queryFn: () => readSkillList(auth, userId, environmentId),
            // One answer for one press: a failure is not asked again, and
            // nothing keeps the answer once the press has it.
            retry: false,
            gcTime: 0,
          }),
        )
        // A failed confirmation opens nothing, whatever the failure.
        .catch(() => undefined);
      if (answer === undefined || !stillAsked()) return undefined;
      if (!newerSincePress()) {
        const shared = queryCache.find({ queryKey: sharedKey, exact: true });
        if (
          shared?.state.fetchStatus === "fetching" &&
          shared.promise === readAtPress
        )
          await queryClient.cancelQueries({ queryKey: sharedKey, exact: true });
        const confirmed = localChanges.reduce<SkillListAnswer | undefined>(
          (list, change) => change(list),
          answer,
        );
        if (!newerSincePress() && confirmed !== undefined)
          queryClient.setQueryData<SkillListAnswer>(sharedKey, confirmed);
      }
      return queryClient.getQueryData<SkillListAnswer>(sharedKey);
    } finally {
      stopWatching();
      confirmationsOut.delete(takeLocalChange);
    }
  };
}

/** What History offers to restore, newest deletion first. A refusal replaces the cached rows. */
export function useDeletedSkillsQuery(
  environmentId: string,
): UseQueryResult<readonly DeletedSkill[] | null> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.deleted(userId, environmentId),
    async (auth, userId) => {
      try {
        const answer = await readSkillStore(
          { auth, environmentId, userId },
          "deleted",
          {},
          deletedSkillsSchema,
        );
        return answer.skills;
      } catch (error) {
        if (error instanceof SkillStoreNotAdmittedError) return null;
        throw error;
      }
    },
    "changing",
    (answer) => answer === null,
  );
}

/** The repositories the environment has skills from; a null `environmentId` reads nothing. */
export function useSkillRepositoriesQuery(
  environmentId: string | null,
): UseQueryResult<readonly SkillRepository[]> {
  return useQuery(
    skillRepositoriesQueryOptions(useSkillStoreViewer(), environmentId),
  );
}

/** Those of several environments, as {@link useSkillRepositoriesQuery} reads one's, as far as they have answered. */
export function useSkillRepositoriesOf(
  environmentIds: readonly string[],
): readonly SkillRepository[] {
  const viewer = useSkillStoreViewer();
  return useQueries({
    queries: environmentIds.map((environmentId) =>
      skillRepositoriesQueryOptions(viewer, environmentId),
    ),
  }).flatMap(({ data }) => data ?? []);
}

function skillRepositoriesQueryOptions(
  viewer: SkillStoreViewer,
  environmentId: string | null,
) {
  return skillStoreReadOptions<readonly SkillRepository[]>(viewer, {
    keyFor: (userId) => skillStoreQueryKeys.repositories(userId, environmentId),
    read:
      environmentId === null
        ? null
        : async (auth, userId) => {
            const answer = await readSkillStore(
              { auth, environmentId, userId },
              "repository/list",
              {},
              skillRepositoriesSchema,
            );
            return answer.repositories;
          },
    freshness: "changing",
    failedAnswer: null,
  });
}

/**
 * The skills in use here from one repository, as `useSkillRepositoriesQuery`
 * holds them at the moment of asking: once a follow is written, the answer
 * read after it, before any render shows it.
 */
export function useSkillsOfRepository(
  environmentId: string,
): (sourceId: string) => readonly string[] {
  const { userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return (sourceId) =>
    queryClient
      .getQueryData<readonly SkillRepository[]>(
        skillStoreQueryKeys.repositories(userId, environmentId),
      )
      ?.find((repository) => repository.sourceId === sourceId)
      ?.skills.map((skill) => skill.skillId) ?? [];
}

/**
 * One skill's versions, oldest first. `null` is a refusal that replaced
 * them: the server refused, or the read was for an account that is no longer
 * signed in. Only a read that succeeds puts versions back. A transport
 * failure throws, so the stored answer, versions or that refusal, stays.
 */
export function useSkillHistoryQuery(
  environmentId: string,
  skillId: string,
): UseQueryResult<SkillHistory | null> {
  return useQuery(
    skillHistoryQueryOptions(useSkillStoreViewer(), environmentId, skillId),
  );
}

/**
 * Several skills' versions, by skill id, each read and kept as
 * {@link useSkillHistoryQuery} does one's, until `isEnough` of what is held: a
 * line can stand for many skills, and would read each again at every focus. A
 * null `environmentId` reads nothing.
 */
export function useSkillHistoriesQuery(
  environmentId: string | null,
  skillIds: readonly string[],
  isEnough: (skillId: string, history: SkillHistory) => boolean,
): ReadonlyMap<string, UseQueryResult<SkillHistory | null>> {
  const viewer = useSkillStoreViewer();
  const histories = useQueries({
    queries:
      environmentId === null
        ? []
        : skillIds.map((skillId) => {
            const read = skillHistoryQueryOptions(
              viewer,
              environmentId,
              skillId,
            );
            return queryOptions({
              ...read,
              enabled: ({ state }) => {
                const held = state.data ?? null;
                return (
                  read.enabled === true &&
                  (held === null || !isEnough(skillId, held))
                );
              },
            });
          }),
  });
  return new Map(histories.map((history, index) => [skillIds[index], history]));
}

function skillHistoryQueryOptions(
  viewer: SkillStoreViewer,
  environmentId: string,
  skillId: string,
) {
  return skillStoreReadOptions<SkillHistory | null>(viewer, {
    keyFor: (userId) =>
      skillStoreQueryKeys.history(userId, environmentId, skillId),
    read: async (auth, userId) => {
      try {
        return await readSkillStore(
          { auth, environmentId, userId },
          "history",
          { skillId },
          skillHistorySchema,
        );
      } catch (error) {
        if (error instanceof SkillStoreUnreachableError) throw error;
        return null;
      }
    },
    freshness: "changing",
    failedAnswer: (answer) => answer === null,
  });
}

/** One version's state and its file list; a null `version` reads nothing (a new skill's empty Now). */
export function useSkillVersionQuery(
  environmentId: string,
  skillId: string,
  version: string | null,
): UseQueryResult<SkillVersion> {
  return useQuery(
    skillVersionQueryOptions(
      useSkillStoreViewer(),
      environmentId,
      skillId,
      version,
    ),
  );
}

export function skillVersionQueryOptions(
  viewer: SkillStoreViewer,
  environmentId: string,
  skillId: string,
  version: string | null,
) {
  return skillStoreReadOptions<SkillVersion>(viewer, {
    keyFor: (userId) =>
      skillStoreQueryKeys.version(userId, environmentId, skillId, version),
    read:
      version === null
        ? null
        : (auth, userId) =>
            readSkillStore(
              { auth, environmentId, userId },
              "version",
              { skillId, version },
              skillVersionSchema,
            ),
    freshness: "opened",
    failedAnswer: null,
  });
}

/** A file as a version lists it: the store reads its bytes for that version. */
export interface SkillFileRef {
  readonly version: string;
  readonly sha256: string;
}

/**
 * One file's text, kept by its fingerprint. `null` data: the file is not
 * text, so it has no preview. A null `file` reads nothing (no file on that
 * side of a diff).
 */
export function useSkillFileTextQuery(
  environmentId: string,
  skillId: string,
  file: SkillFileRef | null,
): UseQueryResult<string | null> {
  return useQuery(
    skillFileTextQueryOptions(
      useSkillStoreViewer(),
      environmentId,
      skillId,
      file,
    ),
  );
}

export function skillFileTextQueryOptions(
  viewer: SkillStoreViewer,
  environmentId: string,
  skillId: string,
  file: SkillFileRef | null,
) {
  return skillStoreReadOptions<string | null>(viewer, {
    keyFor: (userId) =>
      skillStoreQueryKeys.fileText(userId, file?.sha256 ?? null),
    read:
      file === null
        ? null
        : async (auth, userId) => {
            const answer = await readSkillStore(
              { auth, environmentId, userId },
              "files",
              { skillId, version: file.version, sha256: [file.sha256] },
              skillFilesSchema,
            );
            return textIn(answer, file.sha256);
          },
    freshness: "fixed",
    failedAnswer: null,
  });
}

/** One file's text of one of Traycer's skills, as {@link useSkillFileTextQuery} reads a store skill's. */
export function useTraycerSkillFileTextQuery(
  environmentId: string,
  sha256: string,
): UseQueryResult<string | null> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.fileText(userId, sha256),
    async (auth, userId) =>
      textIn(
        await readSkillStore(
          { auth, environmentId, userId },
          "traycer-files",
          { sha256: [sha256] },
          skillFilesSchema,
        ),
        sha256,
      ),
    "fixed",
    null,
  );
}

function textIn(answer: SkillFiles, sha256: string): string | null {
  const read = answer.files.find((entry) => entry.sha256 === sha256);
  if (read === undefined) throw new Error();
  return textOf(decodeBase64(read.content));
}

/** Text when the bytes are UTF-8 with no NUL; anything else has no preview. */
function textOf(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = utf8Text(bytes);
  } catch {
    return null;
  }
  return text.includes("\u0000") ? null : text;
}
