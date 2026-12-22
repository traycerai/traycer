import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorkspaceReadFileRequest } from "@traycer/protocol/host/workspace/unary-schemas";
import { joinPath } from "@/lib/path/cross-platform-path";

/** What a computer answers a file read with: the content, or `null` for no file. */
export type FileRead = (
  request: WorkspaceReadFileRequest,
) => Promise<string | null>;

/** The task document a computer says is at a path, or `null` for none. */
export type DocumentAtPath = (
  filePath: string,
) => ResolveArtifactByPathResult | null;

/** The reads of a computer holding just the files at these full paths. */
export function readsOfFiles(paths: ReadonlyArray<string>): FileRead {
  return ({ workspacePath, filePath }) =>
    Promise.resolve(
      paths.includes(joinPath(workspacePath, filePath)) ? "x" : null,
    );
}

/**
 * A real client of `hostId` whose `workspace.readFile` is `read`'s answer and
 * whose `epic.resolveArtifactByPath` is `documentAt`'s.
 */
export function createFileReadHostClient(
  hostId: string,
  read: FileRead,
  documentAt: DocumentAtPath,
): HostClient<HostRpcRegistry> {
  const entry: HostDirectoryEntry = { ...mockLocalHostEntry, hostId };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "file-read",
      handlers: {
        "workspace.readFile": async (request) => ({
          workspacePath: request.workspacePath,
          filePath: request.filePath,
          content: await read(request),
          truncated: false,
          error: null,
        }),
        "epic.resolveArtifactByPath": ({ filePath }) =>
          Promise.resolve({ artifact: documentAt(filePath) }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return spine.createRequester(entry);
}
