import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GitStage, HostRpcRegistry } from "@traycer/protocol/host";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import type { FileEditIdentity } from "@/lib/workspace/file-edit-runtime";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";

export function useGitGetFileContentsQuery(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly identity: FileEditIdentity;
  readonly previousPath: string | null;
  readonly stage: GitStage;
  readonly enabled: boolean;
}) {
  const { identity } = args;
  const params = useMemo(
    () => ({
      hostId: identity.hostId,
      runningDir: identity.workspacePath,
      filePath: identity.filePath,
      previousPath: args.previousPath,
      stage: args.stage,
    }),
    [identity, args.previousPath, args.stage],
  );
  return useHostQueryWithResponseMap({
    cacheKeyIdentity: ["file-edit", identity.userId],
    captureRequestContext: () => fileEditRuntimeRegistry.captureRead(identity),
    mapResponse: ({ response, requestContext }) => ({
      ...response,
      isCurrentRead: requestContext,
    }),
    client: args.client,
    method: "git.getFileContents",
    params,
    options: {
      enabled: args.enabled,
      staleTime: Infinity,
      gcTime: 30 * 60 * 1000,
    },
  });
}
