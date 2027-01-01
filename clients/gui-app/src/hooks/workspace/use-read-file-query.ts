import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import type { FileEditIdentity } from "@/lib/workspace/file-edit-runtime";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";

const WORKSPACE_FILE_PREVIEW_MAX_BYTES = 500_000;

export function useWorkspaceReadFile(
  client: HostClient<HostRpcRegistry> | null,
  identity: FileEditIdentity,
) {
  const { workspacePath, filePath } = identity;
  const params = useMemo(
    () => ({
      workspacePath,
      filePath,
      maxBytes: WORKSPACE_FILE_PREVIEW_MAX_BYTES,
    }),
    [workspacePath, filePath],
  );

  return useHostQueryWithResponseMap({
    cacheKeyIdentity: ["file-edit", identity.userId],
    captureRequestContext: () => fileEditRuntimeRegistry.captureRead(identity),
    mapResponse: ({ response, requestContext }) => ({
      ...response,
      isCurrentRead: requestContext,
    }),
    client,
    method: "workspace.readFile",
    params,
    options: {
      enabled: workspacePath.length > 0 && filePath.length > 0,
      staleTime: 5_000,
      // A fresh mount (closing and reopening a tab) must never surface a
      // stale cached read - the file may have changed externally while the
      // tab was closed. Scoped here, not globally: other host queries still
      // want cache-first mounts.
      refetchOnMount: "always",
    },
  });
}
