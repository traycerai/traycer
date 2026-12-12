import { useEffect } from "react";
import {
  matchQuery,
  queryOptions,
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
import { useHostBinding } from "@/lib/host";
import { isSkillListOf, skillStoreQueryKeys } from "@/lib/query-keys";
import {
  deletedSkillsSchema,
  skillFilesSchema,
  skillHistorySchema,
  skillListSchema,
  skillVersionSchema,
  type DeletedSkill,
  type SkillHistory,
  type SkillList,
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
 * How fresh a read is kept. Nothing polls.
 * - `changing`: the list, Deleted, a history change under the person, so each
 *   is read again whenever it is shown and when the window regains focus
 *   ({@link useRereadSkillStoreOnFocus}).
 * - `opened`: a version never changes, but which of its places and names this
 *   person may see can, so it is read again each time a dialog shows it.
 * - `fixed`: a file's text never changes under its fingerprint.
 */
type SkillStoreFreshness = "changing" | "opened" | "fixed";

/**
 * One read of the store as the person signed in. `read` is null while there
 * is nothing to read. `failedAnswer` is an answer stored as data that is
 * still a failure, so a sign-in move asks again; null when every failure throws.
 */
function useSkillStoreRead<T>(
  keyFor: (userId: string | null) => QueryKey,
  read: ((auth: SkillStoreAuth, userId: string) => Promise<T>) | null,
  freshness: SkillStoreFreshness,
  failedAnswer: ((answer: T) => boolean) | null,
): UseQueryResult<T> {
  const { auth, userId } = useSkillStoreViewer();
  return useQuery(
    // `auth` only sends as the person the key already names, and `read` reads
    // what the rest of the key names. The user id goes with the call so a
    // retry of this query cannot leave as whoever is signed in now.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: keyFor(userId),
      meta: signInReadMeta(userId, failedAnswer),
      queryFn: () => {
        if (auth === null || userId === null || read === null)
          throw new Error();
        return read(auth, userId);
      },
      enabled: auth !== null && userId !== null && read !== null,
      staleTime: freshness === "changing" ? 0 : Number.POSITIVE_INFINITY,
      refetchOnMount: freshness === "opened" ? "always" : true,
      refetchOnWindowFocus: freshness === "changing",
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
      void queryClient.invalidateQueries(
        { queryKey: skillStoreQueryKeys.changing(userId, environmentId) },
        { cancelRefetch: false },
      );
    };
    window.addEventListener("focus", listener);
    return () => {
      window.removeEventListener("focus", listener);
    };
  }, [environmentId, queryClient, userId]);
}

/**
 * The page's one read: its rows, the Needs approval strip, the sidebar's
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

/** The Deleted tab, newest deletion first. */
export function useDeletedSkillsQuery(
  environmentId: string,
): UseQueryResult<readonly DeletedSkill[]> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.deleted(userId, environmentId),
    async (auth, userId) => {
      const answer = await readSkillStore(
        { auth, environmentId, userId },
        "deleted",
        {},
        deletedSkillsSchema,
      );
      return answer.skills;
    },
    "changing",
    null,
  );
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
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.history(userId, environmentId, skillId),
    async (auth, userId) => {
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
    "changing",
    (answer) => answer === null,
  );
}

/** One version's state and its file list; a null `version` reads nothing (a new skill's empty Now). */
export function useSkillVersionQuery(
  environmentId: string,
  skillId: string,
  version: string | null,
): UseQueryResult<SkillVersion> {
  return useSkillStoreRead(
    (userId) =>
      skillStoreQueryKeys.version(userId, environmentId, skillId, version),
    version === null
      ? null
      : (auth, userId) =>
          readSkillStore(
            { auth, environmentId, userId },
            "version",
            { skillId, version },
            skillVersionSchema,
          ),
    "opened",
    null,
  );
}

/** Two versions of one skill as read for a comparison. */
export type ComparedVersions =
  | { readonly kind: "reading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | {
      readonly kind: "read";
      readonly before: SkillVersion | null;
      readonly after: SkillVersion;
    };

/**
 * The two versions a comparison shows. `beforeVersion` is null where there is
 * nothing before (the first version, or a new skill's empty Now). The review
 * reads them itself, so it knows when the change is on screen.
 */
export function useComparedVersions(
  environmentId: string,
  skillId: string,
  beforeVersion: string | null,
  afterVersion: string,
): ComparedVersions {
  const before = useSkillVersionQuery(environmentId, skillId, beforeVersion);
  const after = useSkillVersionQuery(environmentId, skillId, afterVersion);
  if (before.isError || after.isError)
    return {
      kind: "failed",
      retry: () => {
        if (before.isError) void before.refetch();
        if (after.isError) void after.refetch();
      },
    };
  if (
    after.data === undefined ||
    (beforeVersion !== null && before.data === undefined)
  )
    return { kind: "reading" };
  return { kind: "read", before: before.data ?? null, after: after.data };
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
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.fileText(userId, file?.sha256 ?? null),
    file === null
      ? null
      : async (auth, userId) => {
          const answer = await readSkillStore(
            { auth, environmentId, userId },
            "files",
            { skillId, version: file.version, sha256: [file.sha256] },
            skillFilesSchema,
          );
          const read = answer.files.find(
            (entry) => entry.sha256 === file.sha256,
          );
          if (read === undefined) throw new Error();
          return textOf(decodeBase64(read.content));
        },
    "fixed",
    null,
  );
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
