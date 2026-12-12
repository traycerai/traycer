import { useEffect } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { decodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { skillStoreQueryKeys } from "@/lib/query-keys";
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
  type SkillStoreAuth,
} from "@/lib/skill-store/skill-store-call";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The person signed in, and the service that sends as them. */
export interface SkillStoreViewer {
  readonly auth: AuthService | null;
  readonly userId: string | null;
}

export function useSkillStoreViewer(): SkillStoreViewer {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  return { auth, userId };
}

/**
 * One read of the store as the person signed in; `read` is null while there
 * is nothing to read. `changes`: what it reads changes under the person (the
 * list, Deleted, a history), so it is read again each time it is shown and
 * when the window regains focus ({@link useRereadSkillStoreOnFocus}), and
 * nothing polls. Anything else (a version, a file) never changes once made.
 */
function useSkillStoreRead<T>(
  keyFor: (userId: string | null) => QueryKey,
  read: ((auth: SkillStoreAuth) => Promise<T>) | null,
  changes: boolean,
): UseQueryResult<T> {
  const { auth, userId } = useSkillStoreViewer();
  return useQuery(
    // `auth` only sends as the person the key already names, and `read` reads
    // what the rest of the key names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: keyFor(userId),
      meta: signInReadMeta(userId, null),
      queryFn: () => {
        if (auth === null || read === null) throw new Error();
        return read(auth);
      },
      enabled: auth !== null && userId !== null && read !== null,
      staleTime: changes ? 0 : Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: changes,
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
 * sidebar has not resolved it.
 */
export function useSkillListQuery(
  environmentId: string | null,
): UseQueryResult<SkillList> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.list(userId, environmentId),
    environmentId === null
      ? null
      : (auth) =>
          readSkillStore({ auth, environmentId }, "list", {}, skillListSchema),
    true,
  );
}

/** The Deleted tab, newest deletion first. */
export function useDeletedSkillsQuery(
  environmentId: string,
): UseQueryResult<readonly DeletedSkill[]> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.deleted(userId, environmentId),
    async (auth) => {
      const answer = await readSkillStore(
        { auth, environmentId },
        "deleted",
        {},
        deletedSkillsSchema,
      );
      return answer.skills;
    },
    true,
  );
}

/** One skill's versions, oldest first. */
export function useSkillHistoryQuery(
  environmentId: string,
  skillId: string,
): UseQueryResult<SkillHistory> {
  return useSkillStoreRead(
    (userId) => skillStoreQueryKeys.history(userId, environmentId, skillId),
    (auth) =>
      readSkillStore(
        { auth, environmentId },
        "history",
        { skillId },
        skillHistorySchema,
      ),
    true,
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
      : (auth) =>
          readSkillStore(
            { auth, environmentId },
            "version",
            { skillId, version },
            skillVersionSchema,
          ),
    false,
  );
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
      : async (auth) => {
          const answer = await readSkillStore(
            { auth, environmentId },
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
    false,
  );
}

/** Text when the bytes are UTF-8 with no NUL; anything else has no preview. */
function textOf(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return text.includes("\u0000") ? null : text;
}
