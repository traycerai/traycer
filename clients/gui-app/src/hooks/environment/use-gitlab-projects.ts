import { useState } from "react";
import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  changeGitlabProject,
  GitlabProjectsRefusal,
  readGitlabProjectChoices,
  readGitlabProjects,
  readGitlabProjectsLeft,
  saveGitlabProjects,
  searchGitlabProjects,
} from "@traycer-clients/shared/environment/configuration-gitlab-projects";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import {
  gitlabProjectSearchTextSchema,
  type GitlabFoundProject,
  type GitlabProjectChoicesResponse,
  type GitlabProjectsLeftResponse,
  type GitlabProjectsResponse,
  type GitlabProjectsSaveBody,
  type GitlabProjectsSaveResponse,
} from "@traycer/protocol/environment/gitlab-projects";
import { GITLAB_PROJECTS_COPY } from "@traycer/protocol/environment/gitlab-project-words";
import { refreshGitlabProjectReads } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloud,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  environmentMutationKeys,
  environmentQueryKeys,
} from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** How long typing rests before GitLab is asked. */
const SEARCH_PAUSE_MS = 300;
/** How often the projects are read again while some are being connected. */
const PROGRESS_MS = 2_000;
const NONE_FOUND: readonly GitlabFoundProject[] = [];

/** Under the connector list's key, so whatever reads that list again reads this too. */
function gitlabProjectsKey(environmentId: string, viewerId: string) {
  return [
    ...connectorServicesScopeKey(environmentId, viewerId),
    "gitlab-projects",
  ] as const;
}

/** The connection needs a new Connect before its projects can be read or changed. */
export function gitlabNeedsConnect(error: unknown): boolean {
  return (
    error instanceof GitlabProjectsRefusal &&
    error.code === "connector_sign_in_required"
  );
}

export function useCloudReadAllowed(): boolean {
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return viewerId.length > 0 && authorized;
}

/** Which GitLab projects are on. Null data: this server has no such read. */
export function useGitlabProjectsQuery(
  environmentId: string,
): UseQueryResult<GitlabProjectsResponse | null> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const allowed = useCloudReadAllowed();
  return useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: gitlabProjectsKey(environmentId, viewerId),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      enabled: source !== null && allowed,
      queryFn: () => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return readGitlabProjects(source(), environmentId);
      },
      refetchInterval: ({ state }) =>
        (state.data?.progress ?? null) === null ? false : PROGRESS_MS,
    }),
  );
}

/** The root groups with a bot's account, as the row last read them. */
export function useGitlabAccountsIn(
  environmentId: string | null,
): () => readonly string[] {
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  return () =>
    environmentId === null
      ? []
      : (queries.getQueryData<GitlabProjectsResponse | null>(
          gitlabProjectsKey(environmentId, viewerId),
        )?.accountsIn ?? []);
}

/** A read that fails may mean that GitLab was disconnected, which the row then says. */
async function orReadConnectorsAgain<T>(
  read: Promise<T>,
  queries: QueryClient,
  connectors: QueryKey,
): Promise<T> {
  try {
    return await read;
  } catch (error) {
    void queries.invalidateQueries({ queryKey: connectors });
    throw error;
  }
}

/**
 * One read for each opening of the list. Its handle names the list a save
 * answers to, so nothing reads it again behind the person's ticks.
 */
export function useGitlabProjectChoicesQuery(
  environmentId: string,
): UseQueryResult<GitlabProjectChoicesResponse> {
  const source = useEnvironmentCloud();
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const allowed = useCloudReadAllowed();
  return useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: environmentQueryKeys.gitlabProjectChoices(
        environmentId,
        viewerId,
      ),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      staleTime: Infinity,
      gcTime: 0,
      enabled: source !== null && allowed,
      queryFn: () => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return orReadConnectorsAgain(
          readGitlabProjectChoices(source(), environmentId),
          queries,
          connectorServicesScopeKey(environmentId, viewerId),
        );
      },
    }),
  );
}

/** Puts the list a refused save was answered with in place of the open one. */
export function useReplaceGitlabProjectChoices(
  environmentId: string,
): (list: GitlabProjectChoicesResponse) => void {
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  return (list) =>
    queries.setQueryData(
      environmentQueryKeys.gitlabProjectChoices(environmentId, viewerId),
      list,
    );
}

interface FoundGitlabProjects {
  readonly projects: readonly GitlabFoundProject[];
  /** GitLab hasn't answered for this text yet. */
  readonly searching: boolean;
  /** Asks again after a search that failed. Null while none has. */
  readonly retry: (() => void) | null;
}

/**
 * What GitLab has beyond an open list for the text in its search box. Empty
 * while nothing is known, so a list that can't be searched stays as it is. The
 * server decides what matches. Until it has answered this text, the last answer
 * stands for the projects whose path contains the text.
 */
export function useFoundGitlabProjects(
  environmentId: string,
  list: Pick<GitlabProjectChoicesResponse, "handle" | "more">,
  text: string,
): FoundGitlabProjects {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const allowed = useCloudReadAllowed();
  const { handle } = list;
  const search = useDebouncedValue(text, SEARCH_PAUSE_MS);
  /** The list that turned out not to be searchable. */
  const [closed, setClosed] = useState<string | null>(null);
  const searchable = list.more && closed !== handle;
  const canAsk = source !== null && allowed && searchable;
  const found = useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: [
        ...environmentQueryKeys.gitlabProjectChoices(environmentId, viewerId),
        handle,
        search,
      ],
      meta: signInReadMeta(viewerId, null),
      retry: false,
      staleTime: Infinity,
      gcTime: 0,
      placeholderData: keepPreviousData,
      enabled:
        canAsk && gitlabProjectSearchTextSchema.safeParse(search).success,
      queryFn: ({ signal }) => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return searchGitlabProjects(
          source(),
          environmentId,
          { handle, search },
          signal,
        );
      },
    }),
  );
  if (searchable && found.data === null && !found.isPlaceholderData)
    setClosed(handle);
  const projects = found.data ?? NONE_FOUND;
  // The box is ahead of the question while someone types.
  const ahead = search !== text;
  return {
    projects:
      ahead || found.isPlaceholderData
        ? projects.filter(({ name }) => name.toLowerCase().includes(text))
        : projects,
    searching:
      canAsk &&
      gitlabProjectSearchTextSchema.safeParse(text).success &&
      (ahead || found.isFetching),
    retry: found.isError ? () => void found.refetch() : null,
  };
}

/** The projects the connection has no room for, a page at a time. */
export function useGitlabProjectsLeftQuery(
  environmentId: string,
  text: string,
): UseInfiniteQueryResult<InfiniteData<GitlabProjectsLeftResponse, number>> {
  const source = useEnvironmentCloud();
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const allowed = useCloudReadAllowed();
  const typed = useDebouncedValue(text.trim(), SEARCH_PAUSE_MS);
  const search = gitlabProjectSearchTextSchema.safeParse(typed).data ?? null;
  return useInfiniteQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    infiniteQueryOptions({
      queryKey: environmentQueryKeys.gitlabProjectsLeft(
        environmentId,
        viewerId,
        search,
      ),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      gcTime: 0,
      placeholderData: keepPreviousData,
      enabled: source !== null && allowed,
      initialPageParam: 1,
      queryFn: ({ pageParam }) => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return orReadConnectorsAgain(
          readGitlabProjectsLeft(source(), environmentId, pageParam, search),
          queries,
          connectorServicesScopeKey(environmentId, viewerId),
        );
      },
      getNextPageParam: (last, _pages, page) =>
        last.more ? page + 1 : undefined,
    }),
  );
}

/** Puts a write's own answer where the row reads the projects from. */
async function keepAnsweredProjects(
  queries: QueryClient,
  queryKey: QueryKey,
  answer: GitlabProjectsResponse,
): Promise<void> {
  // A read sent before the write would put the old projects back.
  await queries.cancelQueries({ queryKey });
  queries.setQueryData(queryKey, answer);
}

interface GitlabProjectChange {
  readonly environmentId: string;
  /** "retry" asks GitLab again, "drop" takes a refused project off. */
  readonly action: "retry" | "drop";
  readonly id: string;
}

/** `mayWrite` is asked again just before the request leaves. */
export function useGitlabProjectChange(
  mayWrite: () => boolean,
): UseMutationResult<GitlabProjectsResponse, Error, GitlabProjectChange> {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    GitlabProjectsResponse,
    Error,
    GitlabProjectChange,
    PressedCloudSave
  >(() => press(null), {
    mutationFn: ({ environmentId, action, id }, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        GITLAB_PROJECTS_COPY.failed,
        async (cloud) => {
          if (cloud === null || !mayWrite())
            throw new EnvironmentCloudError(
              "no_response",
              GITLAB_PROJECTS_COPY.failed,
            );
          return changeGitlabProject(cloud, environmentId, action, id);
        },
      ),
    onSuccess: (answer, { environmentId }) =>
      keepAnsweredProjects(
        queries,
        gitlabProjectsKey(environmentId, viewerId),
        answer,
      ),
    onError: (_error, { environmentId }) => {
      void queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(environmentId, viewerId),
      });
    },
    onSettled: () => void refreshGitlabProjectReads(queries),
  });
}

interface GitlabProjectsSave {
  readonly environmentId: string;
  readonly body: GitlabProjectsSaveBody;
}

/** `mayWrite` is asked again just before the request leaves. */
export function useGitlabProjectsSave(
  mayWrite: () => boolean,
): UseMutationResult<GitlabProjectsSaveResponse, Error, GitlabProjectsSave> {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    GitlabProjectsSaveResponse,
    Error,
    GitlabProjectsSave,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.connectorServiceWrite(),
    mutationFn: (save, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        GITLAB_PROJECTS_COPY.failed,
        async (cloud) => {
          if (cloud === null || !mayWrite())
            throw new EnvironmentCloudError(
              "no_response",
              GITLAB_PROJECTS_COPY.failed,
            );
          return saveGitlabProjects(cloud, save.environmentId, save.body);
        },
      ),
    onSuccess: async (answer, save) => {
      if (!("inUse" in answer))
        await keepAnsweredProjects(
          queries,
          gitlabProjectsKey(save.environmentId, viewerId),
          answer,
        );
    },
    // A save whose answer was lost may still have landed, and a refused one
    // may mean that GitLab was disconnected. The failure is shown without
    // waiting for that reread.
    onError: (_error, { environmentId }) => {
      void queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(environmentId, viewerId),
      });
    },
    onSettled: (answer) => {
      if (answer === undefined || !("inUse" in answer))
        void refreshGitlabProjectReads(queries);
    },
  });
}
