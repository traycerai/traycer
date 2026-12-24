import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  GitlabProjectsRefusal,
  readGitlabProjectChoices,
  readGitlabProjects,
  saveGitlabProjects,
} from "@traycer-clients/shared/environment/configuration-gitlab-projects";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  GitlabProjectChoicesResponse,
  GitlabProjectsResponse,
  GitlabProjectsSaveBody,
  GitlabProjectsSaveResponse,
} from "@traycer/protocol/environment/gitlab-projects";
import { refreshGitlabProjectReads } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloud,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { environmentQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export const GITLAB_PROJECTS_SAVE_FAILED = "Couldn't save. Try again.";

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

function useCloudReadAllowed(): boolean {
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return viewerId.length > 0 && authorized;
}

/** How many GitLab projects are on. Null data: this server has no such read. */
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
    }),
  );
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
      queryFn: async () => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        try {
          return await readGitlabProjectChoices(source(), environmentId);
        } catch (error) {
          if (gitlabNeedsConnect(error))
            void queries.invalidateQueries({
              queryKey: connectorServicesScopeKey(environmentId, viewerId),
            });
          throw error;
        }
      },
    }),
  );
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
    mutationFn: (save, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        GITLAB_PROJECTS_SAVE_FAILED,
        async (cloud) => {
          if (cloud === null || !mayWrite())
            throw new EnvironmentCloudError(
              "no_response",
              GITLAB_PROJECTS_SAVE_FAILED,
            );
          return saveGitlabProjects(cloud, save.environmentId, save.body);
        },
      ),
    onSuccess: async (answer, save) => {
      if ("inUse" in answer) return;
      const key = gitlabProjectsKey(save.environmentId, viewerId);
      // A count read sent before the save would put the old number back.
      await queries.cancelQueries({ queryKey: key });
      queries.setQueryData(key, answer);
    },
    // A save whose answer was lost may still have landed. The failure is
    // shown without waiting for that reread.
    onError: (error, save) => {
      void queries.invalidateQueries({
        queryKey: gitlabNeedsConnect(error)
          ? connectorServicesScopeKey(save.environmentId, viewerId)
          : gitlabProjectsKey(save.environmentId, viewerId),
      });
    },
    onSettled: (answer) => {
      if (answer === undefined || !("inUse" in answer))
        void refreshGitlabProjectReads(queries);
    },
  });
}
