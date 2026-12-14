import "../../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  OpenViewBinding,
  OpenViewMaterial,
  OpenViewRead,
  OpenViewRequest,
} from "@traycer/protocol/host/open-view";
import {
  machineReadManifest,
  snapshotManifestInput,
} from "@traycer/protocol/host/open-view-machine";
import { fileContentRevision } from "@/lib/workspace/file-content-revision";
import {
  verifySnapshotBody,
  type SnapshotProof,
} from "../snapshot-opening-proof";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { OpenViewClient } from "@traycer-clients/shared/host-transport/open-view-client";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { WorkspaceFileRef } from "@/stores/epics/canvas/types";
import type { SelectedPaneProps } from "../../opening/selected-pane";
import { WorkspaceOpeningRead } from "@/hooks/workspace/use-read-file-query";
import { MachineOpeningSurface } from "../machine-opening-surface";

const HOST_ID = "host-workspace-opening";
const LOCAL_HOME = { kind: "local", hostId: HOST_ID, generation: 1 } as const;
const EPIC_ID = "epic-workspace-opening";
const WORKSPACE_PATH = "/work/repo";
const FILE_PATH = "docs/large-notes.md";
const READ_ID = "read-workspace-opening";
const BINDING: OpenViewBinding = {
  attemptId: "attempt-workspace-opening",
  viewId: "view-workspace-opening",
};

const queryState = vi.hoisted(() => ({
  calls: [] as Array<{
    readonly cacheKeyIdentity: ReadonlyArray<unknown> | undefined;
    readonly options: {
      readonly enabled?: boolean;
      readonly initialData?: unknown;
    } | null;
  }>,
}));
const renderedContent = vi.hoisted(() => vi.fn<(content: string) => void>());

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: {
    readonly cacheKeyIdentity: ReadonlyArray<unknown> | undefined;
    readonly options: {
      readonly enabled?: boolean;
      readonly initialData?: unknown;
    } | null;
  }) => {
    queryState.calls.push(args);
    return {
      data: args.options?.initialData,
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
      computerNeeded: false,
    };
  },
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable", hostLabel: "Bound host" }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSchemaVersion: () => null,
  useHostSupportsMethod: () => false,
}));
vi.mock("@/hooks/workspace/use-workspace-write-file-mutation", () => ({
  useWorkspaceWriteFile: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/components/diff/diff-edit-provider-loader", () => ({
  preloadDiffEditProvider: () => Promise.resolve(),
}));
vi.mock(
  "@/components/epic-canvas/workspace-file/workspace-file-renderer",
  () => ({
    WorkspaceFileRenderer: (props: { readonly content: string }): ReactNode => {
      renderedContent(props.content);
      return (
        <output data-testid="workspace-file-content-length">
          {props.content.length}
        </output>
      );
    },
  }),
);

import { WORKSPACE_FILE_READ_BYTES } from "@traycer/protocol/host/open-view-machine";

const NODE: WorkspaceFileRef = {
  id: `workspace-file:${HOST_ID}:${WORKSPACE_PATH}:${FILE_PATH}`,
  instanceId: "workspace-file-instance",
  type: "workspace-file",
  name: "large-notes.md",
  hostId: HOST_ID,
  workspacePath: WORKSPACE_PATH,
  filePath: FILE_PATH,
};

function createRequest(revision: string): OpenViewRequest {
  return {
    epicId: EPIC_ID,
    environmentId: null,
    hostId: HOST_ID,
    home: LOCAL_HOME,
    windowId: "window-workspace-opening",
    paneId: NODE.id,
    generation: 1,
    resource: {
      kind: "file",
      workspaceId: WORKSPACE_PATH,
      path: FILE_PATH,
      revision,
      target: null,
    },
    preview: 1,
  };
}

function createRead(revision: string, manifestId: string | null): OpenViewRead {
  return {
    readId: READ_ID,
    cut: { revision, anchor: "start", window: 0, empty: false },
    manifestId,
  };
}

function createPane(args: {
  readonly text: string;
  readonly read?: OpenViewRead;
  readonly binding?: OpenViewBinding;
  readonly resourceRevision?: string;
  readonly phase?: SelectedPaneProps<WorkspaceFileRef>["phase"];
}): {
  readonly pane: SelectedPaneProps<WorkspaceFileRef>;
  readonly signal: AbortSignal;
  readonly abort: AbortController;
  readonly staged: { read: OpenViewRead; result: WorkspaceOpeningRead }[];
  readonly stagedCompletion: Promise<void>;
  readonly failure: () => void;
  readonly failureCompletion: Promise<void>;
} {
  const request = createRequest(args.resourceRevision ?? "current");
  const binding = args.binding ?? BINDING;
  const client = new FakeStreamClient(true);
  const opening = new OpenViewClient({
    client,
    request,
    onEvent: vi.fn(),
    onClose: vi.fn(),
  });
  vi.spyOn(opening, "permits").mockReturnValue(true);
  const abort = new AbortController();
  const staged: { read: OpenViewRead; result: WorkspaceOpeningRead }[] = [];
  let resolveStaged: () => void = () => {};
  const stagedCompletion = new Promise<void>((resolve) => {
    resolveStaged = resolve;
  });
  let resolveFailure: () => void = () => {};
  const failureCompletion = new Promise<void>((resolve) => {
    resolveFailure = resolve;
  });
  const stage = vi.fn<SelectedPaneProps<WorkspaceFileRef>["stage"]>(
    (read, value) => {
      if (value instanceof WorkspaceOpeningRead) {
        staged.push({ read, result: value });
        resolveStaged();
      }
    },
  );
  const fail = vi.fn(() => resolveFailure());
  const material: OpenViewMaterial = { kind: "file", text: args.text };
  const pane: SelectedPaneProps<WorkspaceFileRef> = {
    attemptId: binding.attemptId,
    viewId: binding.viewId,
    request,
    client,
    opening,
    signal: abort.signal,
    binding,
    epicId: EPIC_ID,
    tileId: "pane-workspace-opening",
    viewTabId: "tab-workspace-opening",
    node: NODE,
    isActive: true,
    subscriberId: "subscriber-workspace-opening",
    readId: READ_ID,
    phase: args.phase ?? "confirmed",
    grant: {
      kind: "granted",
      hasBinaryPayload: false,
      binding,
      sequence: 0,
      remainingMs: 10_000,
      canDraft: false,
      home: LOCAL_HOME,
      environmentId: request.environmentId,
    },
    dispatch: {
      begin: () => null,
      allows: () => false,
    },
    preview: null,
    pendingRead: {
      read: args.read ?? createRead("opaque-revision-1", null),
      material,
    },
    authoritative: null,
    cut: args.read?.cut ?? null,
    apply: vi.fn(),
    stage,
    fail,
    retry: vi.fn(),
    anchor: vi.fn(),
    page: vi.fn(),
    discard: vi.fn(),
    onPaint: vi.fn(),
  };
  return {
    pane,
    signal: abort.signal,
    abort,
    staged,
    stagedCompletion,
    failure: fail,
    failureCompletion,
  };
}

function renderSurface(pane: SelectedPaneProps<WorkspaceFileRef>) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TabHostContext value={HOST_ID}>
        <MachineOpeningSurface {...pane} />
      </TabHostContext>
    </QueryClientProvider>,
  );
  return { view, queryClient };
}

afterEach(() => {
  cleanup();
  queryState.calls = [];
  renderedContent.mockReset();
});

it("checks installed snapshot bytes against the complete ordered subscriber manifest", async () => {
  const selection = { kind: "cumulative", filePaths: ["a", "b"] } as const;
  const input = snapshotManifestInput(
    BINDING,
    "subscriber",
    "chat",
    {
      ...selection,
      filePaths: [...selection.filePaths],
    },
    [
      ["a", "v1", null, await fileContentRevision("new")],
      ["b", "v2", await fileContentRevision("old"), null],
    ],
  );
  const proof: SnapshotProof = {
    binding: BINDING,
    subscriberId: "subscriber",
    phase: "confirmed",
    signal: new AbortController().signal,
    fail: vi.fn(),
    request: {
      ...createRequest("current"),
      resource: {
        kind: "chat",
        chatId: "chat",
        ownerUserId: "owner",
        publicId: null,
        target: { kind: "tail" },
        snapshot: { ...selection, filePaths: [...selection.filePaths] },
      },
    },
    cut: {
      revision: JSON.stringify({ snapshot: await fileContentRevision(input) }),
      window: 0,
      anchor: "tail",
      empty: false,
    },
  };
  const rows = [
    { filePath: "a", digest: "v1" },
    { filePath: "b", digest: "v2" },
  ];
  const a = { filePath: "a", beforeContent: null, afterContent: "new" };
  const b = { filePath: "b", beforeContent: "old", afterContent: null };
  await expect(
    verifySnapshotBody({ proof, rows, entries: [a, b] }),
  ).resolves.toBe(true);
  await expect(verifySnapshotBody({ proof, rows, entries: [a] })).resolves.toBe(
    false,
  );
  await expect(
    verifySnapshotBody({
      proof,
      rows,
      entries: [a, { ...b, beforeContent: "changed" }],
    }),
  ).resolves.toBe(false);
  await expect(
    verifySnapshotBody({
      proof,
      rows: [rows[0], { ...rows[1], digest: "v3" }],
      entries: [a, b],
    }),
  ).resolves.toBe(false);
});

describe("workspace file read handoff", () => {
  it("retains a verified file error without reporting useful content", () => {
    const error = "Binary files cannot be previewed.";
    const read = createRead("revision", "manifest");
    const { pane } = createPane({ text: error, read });
    const onUnavailable = vi.fn();
    renderSurface({
      ...pane,
      onUnavailable,
      pendingRead: null,
      authoritative: new WorkspaceOpeningRead(read, {
        workspacePath: WORKSPACE_PATH,
        filePath: FILE_PATH,
        content: null,
        error,
        truncated: false,
      }),
    });
    expect(screen.getByText(error)).toBeTruthy();
    expect(onUnavailable).toHaveBeenCalled();
    expect(pane.onPaint).not.toHaveBeenCalled();
    expect(renderedContent).not.toHaveBeenCalled();
  });

  it("stages and paints the complete 220 KiB read only after its attempt-bound manifest verifies", async () => {
    const text = `# Large notes\n${"x".repeat(220 * 1024)}`;
    expect(new TextEncoder().encode(text).byteLength).toBeGreaterThan(
      192 * 1024,
    );
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(
      WORKSPACE_FILE_READ_BYTES,
    );
    const request = createRequest("current");
    const cut = {
      revision: "opaque-revision-1",
      anchor: "start",
      window: 0,
      empty: false,
    } as const;
    const manifestId = await machineReadManifest(
      request,
      BINDING,
      READ_ID,
      cut,
      { text },
    );
    const read = { readId: READ_ID, cut, manifestId } satisfies OpenViewRead;
    const { pane, staged, stagedCompletion } = createPane({ text, read });

    const { view, queryClient } = renderSurface(pane);
    expect(
      screen.queryByRole("toolbar", { name: "Markdown view mode" }),
    ).toBeNull();
    await stagedCompletion;
    expect(staged).toHaveLength(1);
    expect(staged[0]?.read).toBe(read);
    expect(staged[0]?.result).toBeInstanceOf(WorkspaceOpeningRead);
    expect(staged[0]?.result.data).toEqual({
      workspacePath: WORKSPACE_PATH,
      filePath: FILE_PATH,
      content: text,
      truncated: false,
      error: null,
    });

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TabHostContext value={HOST_ID}>
          <MachineOpeningSurface
            {...pane}
            authoritative={staged[0]?.result ?? null}
          />
        </TabHostContext>
      </QueryClientProvider>,
    );

    expect(
      (await screen.findByTestId("workspace-file-content-length")).textContent,
    ).toBe(String(text.length));
    expect(renderedContent).toHaveBeenCalledWith(text);
    expect(
      screen.getByRole("toolbar", { name: "Markdown view mode" }),
    ).toBeTruthy();
    const query = queryState.calls.at(-1);
    expect(query).toBeDefined();
    expect(query?.cacheKeyIdentity).toEqual([read.readId, read.manifestId]);
    expect(query?.options?.initialData).toEqual(staged[0]?.result.data);
    expect(query?.options?.enabled).toBe(false);
  });

  it.each([
    ["attempt ID", "attempt-mismatch"],
    ["read ID", "read-id-mismatch"],
    ["revision", "revision-mismatch"],
    ["manifest digest", "manifest-mismatch"],
  ])(
    "rejects a %s mismatch without staging or exposing file controls",
    async (_label, mismatch) => {
      const text = "# staged only when verified";
      const cut = {
        revision: "opaque-revision-1",
        anchor: "start",
        window: 0,
        empty: false,
      } as const;
      const resourceRevision =
        mismatch === "revision-mismatch" ? "pinned-revision" : "current";
      const validManifest = await machineReadManifest(
        createRequest(resourceRevision),
        BINDING,
        READ_ID,
        cut,
        { text },
      );
      const read = createRead(
        mismatch === "revision-mismatch" ? "different-revision" : cut.revision,
        mismatch === "manifest-mismatch" ? "f".repeat(64) : validManifest,
      );
      const { pane, staged, failure, failureCompletion } = createPane({
        text,
        read:
          mismatch === "read-id-mismatch"
            ? { ...read, readId: "different-read" }
            : read,
        binding:
          mismatch === "attempt-mismatch"
            ? { ...BINDING, attemptId: "different-attempt" }
            : BINDING,
        resourceRevision,
      });

      renderSurface(pane);
      await failureCompletion;
      expect(failure).toHaveBeenCalledOnce();
      expect(staged).toHaveLength(0);
      expect(
        screen.queryByRole("toolbar", { name: "Markdown view mode" }),
      ).toBeNull();
      expect(screen.queryByTestId("workspace-file-settings")).toBeNull();
    },
  );

  it("does not stage a verified read after the pane is aborted during manifest verification", async () => {
    const text = "# abort before installation";
    const cut = {
      revision: "opaque-revision-1",
      anchor: "start",
      window: 0,
      empty: false,
    } as const;
    const manifestId = await machineReadManifest(
      createRequest("current"),
      BINDING,
      READ_ID,
      cut,
      { text },
    );
    const { pane, staged, signal, abort } = createPane({
      text,
      read: { readId: READ_ID, cut, manifestId },
    });

    let releaseDigest: ((digest: ArrayBuffer) => void) | null = null;
    const pendingDigest = new Promise<ArrayBuffer>((resolve) => {
      releaseDigest = resolve;
    });
    let resolveDigestStarted: () => void = () => {};
    const digestStarted = new Promise<void>((resolve) => {
      resolveDigestStarted = resolve;
    });
    const digest = vi.spyOn(crypto.subtle, "digest").mockImplementation(() => {
      resolveDigestStarted();
      return pendingDigest;
    });
    renderSurface(pane);
    await digestStarted;
    expect(digest).toHaveBeenCalledOnce();
    await act(async () => {
      abort.abort();
      releaseDigest?.(new ArrayBuffer(32));
      await pendingDigest;
    });
    expect(signal.aborted).toBe(true);
    expect(pane.fail).not.toHaveBeenCalled();
    expect(staged).toHaveLength(0);
    expect(
      screen.queryByRole("toolbar", { name: "Markdown view mode" }),
    ).toBeNull();
    digest.mockRestore();
  });
});
