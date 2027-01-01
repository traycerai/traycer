import "../../../../../__tests__/test-browser-apis";
import { createHash } from "node:crypto";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  type RenderResult,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import type { FileEditRuntime } from "@/lib/workspace/file-edit-runtime";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { useGitDiffEditing } from "../../git-diff/git-diff-editing";
import { TabHostProvider } from "../../tab-host-provider";
import { WorkspaceFileTile } from "../workspace-file-tile";

let client: HostClient<HostRpcRegistry>;
let editorText: string;

vi.mock("@/components/diff/diff-edit-provider-loader", () => ({
  preloadDiffEditProvider: () => Promise.resolve(),
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable", hostLabel: "Host" }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => client,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSchemaVersion: () => null,
  useHostSupportsMethod: () => true,
}));
vi.mock(
  "@/components/epic-canvas/workspace-file/workspace-file-renderer",
  () => ({ WorkspaceFileRenderer: () => null }),
);
vi.mock("@/components/diff/diff-click-to-edit", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/diff/diff-click-to-edit")
  >()),
  getRegisteredDiffEditor: () => ({
    refreshCleanFile: (previous: string, next: string) => {
      if (previous !== editorText) return false;
      editorText = next;
      return true;
    },
  }),
}));

// Settle revision checks inside act, without racing the native digest job.
function revision(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
vi.mock("@/lib/workspace/file-content-revision", () => ({
  fileContentRevision: (text: string) => Promise.resolve(revision(text)),
}));

const identity = {
  userId: null,
  hostId: mockLocalHostEntry.hostId,
  workspacePath: "/work/repo",
  filePath: "src/index.ts",
};

afterEach(() => {
  cleanup();
  fileEditRuntimeRegistry.resetForTesting();
});

interface HostGates {
  /** Delays a read's answer. The answer keeps the text the read found. */
  readonly beforeReadAnswers: (content: string) => Promise<void>;
  /** Delays a write the host has accepted but not yet put on disk. */
  readonly beforeWriteCommits: (content: string) => Promise<void>;
}

function startHost(queries: QueryClient, gates: HostGates) {
  const host: { disk: string; readonly writes: string[] } = {
    disk: "initial",
    writes: [],
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queries),
    findHostById: (hostId) =>
      hostId === identity.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => crypto.randomUUID(),
      handlers: {
        "workspace.readFile": async ({ workspacePath, filePath }) => {
          const content = host.disk;
          await gates.beforeReadAnswers(content);
          return {
            workspacePath,
            filePath,
            content,
            truncated: false,
            error: null,
          };
        },
        "git.getFileContents": async ({ runningDir, filePath }) => {
          const file = { name: filePath, contents: host.disk };
          await gates.beforeReadAnswers(file.contents);
          return {
            runningDir,
            filePath,
            oldFile: { name: filePath, contents: "base" },
            newFile: file,
            worktreeFile: file,
            error: null,
          };
        },
        "workspace.writeFile": async ({
          workspacePath,
          filePath,
          content,
          expectedRevision,
        }) => {
          const currentRevision = revision(host.disk);
          const accepted = currentRevision === expectedRevision;
          host.writes.push(`${content}: ${accepted ? "saved" : "refused"}`);
          if (!accepted) {
            return {
              workspacePath,
              filePath,
              status: "conflict",
              currentRevision,
              error: "changed",
            };
          }
          await gates.beforeWriteCommits(content);
          host.disk = content;
          return {
            workspacePath,
            filePath,
            status: "saved",
            revision: revision(content),
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  client = spine.createRequester(mockLocalHostEntry);
  return host;
}

function openFileTab(queries: QueryClient, instanceId: string): RenderResult {
  return render(
    <QueryClientProvider client={queries}>
      <TabHostProvider hostId={identity.hostId}>
        <WorkspaceFileTile
          node={{
            ...identity,
            id: "file",
            instanceId,
            type: "workspace-file",
            name: "index.ts",
          }}
          viewTabId="view"
          isActive
        />
      </TabHostProvider>
    </QueryClientProvider>,
  );
}

async function startEditing(instanceId: string): Promise<{
  readonly runtime: FileEditRuntime;
  readonly save: (text: string) => Promise<void>;
}> {
  await waitFor(() =>
    expect(fileEditRuntimeRegistry.get(identity)?.store.getState().status).toBe(
      "clean",
    ),
  );
  const runtime = fileEditRuntimeRegistry.get(identity);
  if (runtime === null) throw new Error("No file session");
  const surfaceId = `view:workspace-file:${instanceId}`;
  act(() => {
    expect(runtime.claimOwnership(surfaceId)).toBe(true);
  });
  editorText = runtime.store.getState().draftContent;
  return {
    runtime,
    save: async (text) => {
      editorText = text;
      expect(runtime.setDraft(surfaceId, text)).toBe(true);
      await runtime.flush();
    },
  };
}

it("keeps the second save when the first read reaches the editor late", async () => {
  const queries = createAppQueryClient();
  const readA = Promise.withResolvers<void>();
  const releaseA = Promise.withResolvers<void>();
  const readAPublished = Promise.withResolvers<string>();
  const readAB = Promise.withResolvers<void>();
  const releaseAB = Promise.withResolvers<void>();
  const host = startHost(queries, {
    beforeReadAnswers: async (content) => {
      if (content === "A") {
        readA.resolve();
        await releaseA.promise;
      }
      if (content === "AB" || content === "ABC") {
        readAB.resolve();
        await releaseAB.promise;
      }
    },
    beforeWriteCommits: async (content) => {
      if (content !== "AB") return;
      releaseA.resolve();
      await readAPublished.promise;
    },
  });
  openFileTab(queries, "file");
  const { runtime, save } = await startEditing("file");
  queries.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const data: unknown = event.action.data;
    if (
      typeof data === "object" &&
      data !== null &&
      "content" in data &&
      data.content === "A"
    ) {
      readAPublished.resolve(runtime.store.getState().status);
    }
  });

  await act(() => save("A"));
  await readA.promise;
  await act(() => save("AB"));
  await readAB.promise;
  const shown = editorText;
  await act(() => save(`${shown}C`));
  const status = runtime.store.getState().status;

  expect({
    statusWhenReadAArrived: await readAPublished.promise,
    shown,
    writes: host.writes,
    status,
    disk: host.disk,
  }).toEqual({
    statusWhenReadAArrived: "saving",
    shown: "AB",
    writes: ["A: saved", "AB: saved", "ABC: saved"],
    status: "clean",
    disk: "ABC",
  });

  // A fresh external revert is valid even with identical text still cached.
  host.disk = "A";
  await act(() => queries.refetchQueries({ type: "active" }));
  releaseAB.resolve();
  await waitFor(() =>
    expect({
      shown: editorText,
      draft: runtime.store.getState().draftContent,
      status: runtime.store.getState().status,
    }).toEqual({ shown: "A", draft: "A", status: "clean" }),
  );
});

async function reopenInGit(queries: QueryClient) {
  const { filePath: path, hostId, workspacePath: runningDir } = identity;
  const refs = { headSha: "head", stagedOid: "index", worktreeOid: "worktree" };
  const { result } = renderHook(
    () =>
      useGitDiffEditing({
        client,
        hostId,
        runningDir,
        surfaceId: "git",
        file: {
          ...refs,
          path,
          previousPath: null,
          status: "modified",
          stage: "unstaged",
          insertions: 1,
          deletions: 1,
          isBinary: false,
          sizeBytes: 7,
        },
        isActive: true,
        interactionEnabled: true,
        currentDiff: {
          ...refs,
          filePath: path,
          patch: "diff --git a/src/index.ts b/src/index.ts\n",
          isTruncated: false,
          truncatedAfterBytes: null,
          isBinary: false,
        },
        currentComparisonIdentity: "comparison",
        resumeDetachedDraft: true,
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(result.current.active).toBe(true));
  const session = result.current.editSession;
  const runtime = fileEditRuntimeRegistry.get(identity);
  if (!session || !runtime) throw new Error("No Git edit session");
  editorText = session.newFile.contents;
  return {
    runtime,
    save: async (text: string) => {
      session.editorOptions.onChange?.({
        file: { name: path, contents: text },
      });
      await runtime.flush();
    },
  };
}

it.each(["file tab", "Git diff"])(
  "opens the saved text in a %s when the last write finishes during the read",
  async (surface) => {
    const queries = createAppQueryClient();
    const writeStarted = Promise.withResolvers<void>();
    const releaseWrite = Promise.withResolvers<void>();
    const reopenedReadStarted = Promise.withResolvers<void>();
    const releaseReopenedRead = Promise.withResolvers<void>();
    let holdNextRead = false;
    const host = startHost(queries, {
      // Only one read is held: any read asked for after it answers at once.
      beforeReadAnswers: async () => {
        if (!holdNextRead) return;
        holdNextRead = false;
        reopenedReadStarted.resolve();
        await releaseReopenedRead.promise;
      },
      beforeWriteCommits: async (content) => {
        if (content !== "edited") return;
        writeStarted.resolve();
        await releaseWrite.promise;
      },
    });
    const firstTab = openFileTab(queries, "file");
    const firstEditor = await startEditing("file");
    let lastSave = Promise.resolve();
    act(() => {
      lastSave = firstEditor.save("edited");
    });
    await act(() => writeStarted.promise);

    firstTab.unmount();
    // The new tab must ask the host, not show the closed tab's cached read.
    queries.removeQueries({ type: "inactive" });
    holdNextRead = true;
    const git = surface === "Git diff" ? reopenInGit(queries) : null;
    if (!git) openFileTab(queries, "file-2");
    await act(() => reopenedReadStarted.promise);

    releaseWrite.resolve();
    await act(() => lastSave);
    expect(fileEditRuntimeRegistry.get(identity)).toBeNull();

    releaseReopenedRead.resolve();
    const { runtime, save } = await (git ?? startEditing("file-2"));
    const shown = editorText;
    await act(() => save(`${shown} again`));

    expect({
      shown,
      writes: host.writes,
      status: runtime.store.getState().status,
      disk: host.disk,
    }).toEqual({
      shown: "edited",
      writes: ["edited: saved", "edited again: saved"],
      status: "clean",
      disk: "edited again",
    });
  },
);
