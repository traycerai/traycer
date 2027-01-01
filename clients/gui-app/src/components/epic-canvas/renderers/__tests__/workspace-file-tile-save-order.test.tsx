import "../../../../../__tests__/test-browser-apis";
import { createHash } from "node:crypto";
import { parsePatchFiles } from "@pierre/diffs";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  type RenderResult,
  screen,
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
import {
  setWorkspaceFileRevealTarget,
  useWorkspaceFileRevealStore,
} from "@/stores/epics/canvas/workspace-file-reveal-store";
import { useGitDiffEditing } from "../../git-diff/git-diff-editing";
import { TabHostProvider } from "../../tab-host-provider";
import { WorkspaceFileTile } from "../workspace-file-tile";

let client: HostClient<HostRpcRegistry>;
let editorText: string;
const renderFile = vi.hoisted(() =>
  vi.fn<
    (props: {
      readonly content: string;
      readonly revealLine: number | null;
    }) => void
  >(),
);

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
  () => ({
    WorkspaceFileRenderer: (props: {
      readonly content: string;
      readonly revealLine: number | null;
    }) => {
      renderFile(props);
      return null;
    },
  }),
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
  vi.restoreAllMocks();
  fileEditRuntimeRegistry.resetForTesting();
  renderFile.mockClear();
  useWorkspaceFileRevealStore.setState({ targetsByKey: {} }, true);
});

interface HostGates {
  /** Delays a read's answer. The answer keeps the text the read found. */
  readonly beforeReadAnswers: (content: string) => Promise<void>;
  /** Delays a write the host has accepted but not yet put on disk. */
  readonly beforeWriteCommits: (content: string) => Promise<void>;
  /** Delays the answer to a write that is already on disk. */
  readonly beforeWriteAnswers: () => Promise<void>;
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
        "workspace.readFile": async ({ workspacePath, filePath, maxBytes }) => {
          const content = host.disk;
          await gates.beforeReadAnswers(content);
          return {
            workspacePath,
            filePath,
            // The files here are ASCII, so a character is a byte.
            content: content.slice(0, maxBytes),
            truncated: content.length > maxBytes,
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
          await gates.beforeWriteAnswers();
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
    beforeWriteAnswers: () => Promise.resolve(),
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
      beforeWriteAnswers: () => Promise.resolve(),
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

it("shows a cut-off file and reads it again when the save is acknowledged during the read", async () => {
  const queries = createAppQueryClient();
  const writeOnDisk = Promise.withResolvers<void>();
  const releaseWriteAnswer = Promise.withResolvers<void>();
  const reopenedReadStarted = Promise.withResolvers<void>();
  const releaseReopenedRead = Promise.withResolvers<void>();
  let holdNextRead = false;
  let reads = 0;
  startHost(queries, {
    beforeReadAnswers: async () => {
      reads += 1;
      if (!holdNextRead) return;
      holdNextRead = false;
      reopenedReadStarted.resolve();
      await releaseReopenedRead.promise;
    },
    beforeWriteCommits: () => Promise.resolve(),
    beforeWriteAnswers: async () => {
      writeOnDisk.resolve();
      await releaseWriteAnswer.promise;
    },
  });
  const firstTab = openFileTab(queries, "file");
  const firstEditor = await startEditing("file");
  let lastSave = Promise.resolve();
  act(() => {
    lastSave = firstEditor.save("a".repeat(500_001));
  });
  await act(() => writeOnDisk.promise);

  firstTab.unmount();
  queries.removeQueries({ type: "inactive" });
  renderFile.mockClear();
  reads = 0;
  holdNextRead = true;
  openFileTab(queries, "file-2");
  await act(() => reopenedReadStarted.promise);
  releaseWriteAnswer.resolve();
  await act(() => lastSave);
  releaseReopenedRead.resolve();

  await waitFor(() =>
    expect({
      reads,
      isFetching: queries.isFetching(),
      shownLength: renderFile.mock.lastCall?.[0].content.length,
    }).toEqual({ reads: 2, isFetching: 0, shownLength: 500_000 }),
  );
});

it("takes a line link to the cached file while a fresh read is pending", async () => {
  const queries = createAppQueryClient();
  const writeStarted = Promise.withResolvers<void>();
  const releaseWrite = Promise.withResolvers<void>();
  const reopenedReadStarted = Promise.withResolvers<void>();
  const releaseReopenedRead = Promise.withResolvers<void>();
  let holdNextRead = false;
  const host = startHost(queries, {
    beforeReadAnswers: async () => {
      if (!holdNextRead) return;
      holdNextRead = false;
      reopenedReadStarted.resolve();
      await releaseReopenedRead.promise;
    },
    beforeWriteCommits: async () => {
      writeStarted.resolve();
      await releaseWrite.promise;
    },
    beforeWriteAnswers: () => Promise.resolve(),
  });
  host.disk = "one\ntwo\nthree";
  const firstTab = openFileTab(queries, "file");
  const firstEditor = await startEditing("file");
  let lastSave = Promise.resolve();
  act(() => {
    lastSave = firstEditor.save("one\ntwo\nthree\nfour");
  });
  await act(() => writeStarted.promise);

  // Closed before the save lands, so the cache keeps the read made before it.
  firstTab.unmount();
  releaseWrite.resolve();
  await act(() => lastSave);
  setWorkspaceFileRevealTarget("view", "file", 3, null);
  renderFile.mockClear();
  holdNextRead = true;
  openFileTab(queries, "file-2");
  await act(() => reopenedReadStarted.promise);

  expect(renderFile.mock.lastCall?.[0]).toMatchObject({
    content: "one\ntwo\nthree",
    revealLine: 3,
  });
  releaseReopenedRead.resolve();
  await waitFor(() =>
    expect({
      rendered: renderFile.mock.lastCall?.[0],
      attachedDraft: fileEditRuntimeRegistry.get(identity)?.store.getState()
        .draftContent,
    }).toMatchObject({
      rendered: {
        content: "one\ntwo\nthree\nfour",
        revealLine: 3,
      },
      attachedDraft: "one\ntwo\nthree\nfour",
    }),
  );
});

function mountGitEditing(queries: QueryClient) {
  const { filePath: path, hostId, workspacePath: runningDir } = identity;
  const refs = { headSha: "head", stagedOid: "index", worktreeOid: "worktree" };
  return renderHook(
    ({ comparison }: { readonly comparison: string }) =>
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
          patch:
            "diff --git a/src/index.ts b/src/index.ts\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-base\n+initial\n",
          isTruncated: false,
          truncatedAfterBytes: null,
          isBinary: false,
        },
        currentComparisonIdentity: comparison,
        resumeDetachedDraft: false,
      }),
    {
      initialProps: { comparison: "comparison-1" },
      wrapper: ({ children }) => (
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      ),
    },
  );
}

it("rechecks Git worktree drift when a save finishes during the read", async () => {
  const queries = createAppQueryClient();
  const writeStarted = Promise.withResolvers<void>();
  const releaseWrite = Promise.withResolvers<void>();
  const driftReadStarted = Promise.withResolvers<void>();
  const releaseDriftRead = Promise.withResolvers<void>();
  let holdNextRead = false;
  let reads = 0;
  const host = startHost(queries, {
    beforeReadAnswers: async () => {
      reads += 1;
      if (!holdNextRead) return;
      holdNextRead = false;
      driftReadStarted.resolve();
      await releaseDriftRead.promise;
    },
    beforeWriteCommits: async (content) => {
      if (content !== "saved") return;
      writeStarted.resolve();
      await releaseWrite.promise;
    },
    beforeWriteAnswers: () => Promise.resolve(),
  });
  const git = mountGitEditing(queries);
  act(() => {
    git.result.current.editAdapter.activateEmptyOrigin();
  });
  await waitFor(() => expect(git.result.current.active).toBe(true));
  const session = git.result.current.editSession;
  const runtime = fileEditRuntimeRegistry.get(identity);
  if (!session || !runtime) throw new Error("No Git edit session");

  let pendingSave = Promise.resolve();
  act(() => {
    session.editorOptions.onChange?.({
      file: { name: identity.filePath, contents: "saved" },
    });
    pendingSave = runtime.flush();
  });
  await act(() => writeStarted.promise);

  reads = 0;
  holdNextRead = true;
  git.rerender({ comparison: "comparison-2" });
  await act(() => driftReadStarted.promise);

  releaseWrite.resolve();
  await act(() => pendingSave);
  releaseDriftRead.resolve();

  await waitFor(() =>
    expect({
      reads,
      isFetching: queries.isFetching(),
      stale: git.result.current.stale,
    }).toEqual({ reads: 2, isFetching: 0, stale: false }),
  );

  host.disk = "outside";
  git.rerender({ comparison: "comparison-3" });
  await waitFor(() => expect(git.result.current.stale).toBe(true));
});

it("rereads in the file tab when Keep mine receives a pre-save read, and surfaces a failed reread", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1_000);
  const queries = createAppQueryClient();
  queries.setDefaultOptions({
    queries: { ...queries.getDefaultOptions().queries, retry: false },
  });
  const keepMineReadStarted = Promise.withResolvers<void>();
  const releaseKeepMineRead = Promise.withResolvers<void>();
  const secondKeepMineReadStarted = Promise.withResolvers<void>();
  const releaseSecondKeepMineRead = Promise.withResolvers<void>();
  let holdRead: "first" | "second" | null = null;
  let failReads = false;
  const host = startHost(queries, {
    beforeReadAnswers: async () => {
      if (failReads) throw new Error("Host unreachable");
      if (holdRead === "first") {
        holdRead = null;
        keepMineReadStarted.resolve();
        await releaseKeepMineRead.promise;
      }
      if (holdRead === "second") {
        holdRead = null;
        secondKeepMineReadStarted.resolve();
        await releaseSecondKeepMineRead.promise;
      }
    },
    beforeWriteCommits: () => Promise.resolve(),
    beforeWriteAnswers: () => Promise.resolve(),
  });
  openFileTab(queries, "file");
  const { runtime, save } = await startEditing("file");
  await act(() => save("seed"));

  host.disk = "outside-1";
  await act(() => save("mine-1"));
  expect(runtime.store.getState().status).toBe("conflict");

  holdRead = "first";
  fireEvent.click(await screen.findByRole("button", { name: "Conflict" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep mine" }));
  await keepMineReadStarted.promise;

  // A peer save in the same clock tick rotates the save token without changing
  // lastSavedAt, then a newer edit hits a second external change.
  await act(() =>
    runtime.resolveKeepMine({
      content: "outside-1",
      revision: revision("outside-1"),
    }),
  );
  expect(host.disk).toBe("mine-1");
  host.disk = "outside-2";
  await act(() => save("mine-2"));
  expect(runtime.store.getState().status).toBe("conflict");
  releaseKeepMineRead.resolve();

  await waitFor(() =>
    expect({
      status: runtime.store.getState().status,
      disk: host.disk,
      lastWrite: host.writes.at(-1),
    }).toEqual({
      status: "clean",
      disk: "mine-2",
      lastWrite: "mine-2: saved",
    }),
  );

  // When the fresh reread itself fails, today's error is shown instead of silence.
  host.disk = "outside-3";
  await act(() => save("mine-3"));
  expect(runtime.store.getState().status).toBe("conflict");

  holdRead = "second";
  fireEvent.click(await screen.findByRole("button", { name: "Conflict" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep mine" }));
  await secondKeepMineReadStarted.promise;

  await act(() =>
    runtime.resolveKeepMine({
      content: "outside-3",
      revision: revision("outside-3"),
    }),
  );
  host.disk = "outside-4";
  await act(() => save("mine-4"));
  expect(runtime.store.getState().status).toBe("conflict");
  failReads = true;
  releaseSecondKeepMineRead.resolve();

  await waitFor(() =>
    expect({
      status: runtime.store.getState().status,
      draft: runtime.store.getState().draftContent,
      error: runtime.store.getState().error,
    }).toEqual({
      status: "conflict",
      draft: "mine-4",
      error: "Host unreachable",
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Conflict" }));
  expect(await screen.findByText("Host unreachable")).toBeTruthy();
});

it("rereads full file contents when expanding a Git diff spans a save", async () => {
  const queries = createAppQueryClient();
  const writeStarted = Promise.withResolvers<void>();
  const releaseWrite = Promise.withResolvers<void>();
  const expandReadStarted = Promise.withResolvers<void>();
  const releaseExpandRead = Promise.withResolvers<void>();
  let holdNextRead = false;
  let reads = 0;
  startHost(queries, {
    beforeReadAnswers: async () => {
      reads += 1;
      if (!holdNextRead) return;
      holdNextRead = false;
      expandReadStarted.resolve();
      await releaseExpandRead.promise;
    },
    beforeWriteCommits: async (content) => {
      if (content !== "saved") return;
      writeStarted.resolve();
      await releaseWrite.promise;
    },
    beforeWriteAnswers: () => Promise.resolve(),
  });
  const firstTab = openFileTab(queries, "file");
  const firstEditor = await startEditing("file");
  let lastSave = Promise.resolve();
  act(() => {
    lastSave = firstEditor.save("saved");
  });
  await act(() => writeStarted.promise);
  firstTab.unmount();

  const git = mountGitEditing(queries);
  const loadDiffFiles = git.result.current.loadDiffFiles;
  if (!loadDiffFiles) throw new Error("Missing loadDiffFiles");
  const [parsed] = parsePatchFiles(
    "diff --git a/src/index.ts b/src/index.ts\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1 +1 @@\n-base\n+initial\n",
  );
  const [partialDiff] = parsed.files;
  reads = 0;
  holdNextRead = true;
  const expandedPromise = loadDiffFiles(partialDiff);
  await act(() => expandReadStarted.promise);

  releaseWrite.resolve();
  await act(() => lastSave);
  releaseExpandRead.resolve();

  const expanded = await expandedPromise;
  expect({
    reads,
    newContents: expanded.newFile.contents,
  }).toEqual({
    reads: 2,
    newContents: "saved",
  });
});
