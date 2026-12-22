import { useUnsyncedCloseDialog } from "@/components/layout/dialogs/use-unsynced-close-dialog";
import { epicHoldsUnsavedDraft } from "@/lib/epics/epic-draft-guard";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import type { HeaderTab } from "@/stores/tabs/types";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import {
  discardEpicDeviceCopyOnClose,
  discardEpicDeviceCopy,
  drainEpicUnsyncedEdits,
  epicHasUnsyncedEdits,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, type ComponentType, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeChange, NodeProps } from "@xyflow/react";
import {
  canvasSnapshot,
  createCanvasStreamClient,
} from "./canvas-records-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CanvasFlowNode } from "../canvas-node-context";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import type { CanvasStreamClient } from "../records-canvas-layout-store";
import { useRecordsCanvasLayout } from "../use-canvas-layout";

interface FlowInstance {
  readonly screenToFlowPosition: (point: { x: number; y: number }) => {
    x: number;
    y: number;
  };
  readonly zoomTo: (zoom: number) => void;
  readonly setCenter: (x: number, y: number, options: object) => void;
  readonly fitView: (options: object) => void;
  readonly setViewport: (viewport: {
    readonly x: number;
    readonly y: number;
    readonly zoom: number;
  }) => Promise<boolean>;
}

interface FlowProps {
  readonly nodes: CanvasFlowNode[];
  readonly nodeTypes: Readonly<
    Record<string, ComponentType<NodeProps<CanvasFlowNode>>>
  >;
  readonly onNodesChange: (changes: NodeChange<CanvasFlowNode>[]) => void;
  readonly onInit: (flow: FlowInstance) => void;
  readonly children: ReactNode;
}

const mockFlow = vi.hoisted(() => ({
  nodes: [] as CanvasFlowNode[],
  onNodesChange: null as
    | ((changes: NodeChange<CanvasFlowNode>[]) => void)
    | null,
}));

vi.mock("@xyflow/react", async () => {
  const { useEffect } = await import("react");
  return {
    ReactFlow: ({
      nodes,
      nodeTypes,
      onNodesChange,
      onInit,
      children,
    }: FlowProps) => {
      useEffect(() => {
        mockFlow.nodes = nodes;
        mockFlow.onNodesChange = onNodesChange;
      }, [nodes, onNodesChange]);
      useEffect(() => {
        onInit({
          screenToFlowPosition: (point) => point,
          zoomTo: () => undefined,
          setCenter: () => undefined,
          fitView: () => undefined,
          setViewport: () => Promise.resolve(true),
        });
      }, [onInit]);
      const renderedNodes = nodes.map((node) => {
        if (!node.type) return null;
        const FlowNode = nodeTypes[node.type];
        return (
          <FlowNode
            key={node.id}
            id={node.id}
            type={node.type}
            data={node.data}
            selected={node.selected ?? false}
            dragging={false}
            zIndex={node.zIndex ?? 0}
            selectable
            deletable={false}
            draggable
            isConnectable={false}
            positionAbsoluteX={node.position.x}
            positionAbsoluteY={node.position.y}
          />
        );
      });
      return (
        <div
          className="react-flow__pane"
          role="group"
          aria-label="Canvas workspace"
        >
          {renderedNodes}
          {children}
        </div>
      );
    },
    Background: () => null,
    NodeResizer: () => null,
    NodeToolbar: (props: { readonly children: ReactNode }) => props.children,
    Position: { Top: "top" },
    useStore: <T,>(selector: (state: { transform: number[] }) => T): T =>
      selector({ transform: [0, 0, 1] }),
  };
});

let liveStore: CanvasLayoutStorePort | null = null;

function LiveEditor({
  client,
  editorId,
  owner,
}: {
  readonly client: CanvasStreamClient;
  readonly editorId?: string;
  readonly owner?: string;
}) {
  const store = useRecordsCanvasLayout(client, "epic-1", "art-1", {
    retain: null,
    hostId: "test-host",
    editorId: editorId ?? null,
    identity: owner ?? "owner-one",
    generation: null,
    viewOnly: false,
    owner: () => owner ?? "owner-one",
  });
  useEffect(() => {
    liveStore = store;
    return () => {
      liveStore = null;
    };
  }, [store]);
  if (store === null) return <div role="status">Opening canvas…</div>;
  return (
    <CanvasArtifactEditor
      artifactId="art-1"
      store={store}
      awareness={null}
      user={{ name: "Ada", color: "#112233" }}
      sourceForBoard={() => null}
      boardFiles={null}
      frameEvents={null}
      liveSlotBudget={0}
      boardByteLengths={null}
    />
  );
}

function mountedStore(): CanvasLayoutStorePort {
  if (liveStore === null) throw new Error("Missing live canvas store");
  return liveStore;
}

function node(id: string): CanvasFlowNode {
  const found = mockFlow.nodes.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`missing canvas node ${id}`);
  return found;
}

function selectNodes(ids: readonly string[]): void {
  const onNodesChange = mockFlow.onNodesChange;
  if (onNodesChange === null)
    throw new Error("Canvas did not mount React Flow");
  act(() => {
    onNodesChange(
      ids.map(
        (id) =>
          ({
            type: "select",
            id,
            selected: true,
          }) satisfies NodeChange<CanvasFlowNode>,
      ),
    );
  });
}

afterEach(() => {
  cleanup();
  mockFlow.nodes = [];
  mockFlow.onNodesChange = null;
});

describe("the Records canvas editor across a held reconnect", () => {
  it("restores board and note selection after a held reconnect without accepting offline edits", () => {
    const { client, sessions } = createCanvasStreamClient();
    render(
      <TooltipProvider>
        <LiveEditor client={client} />
      </TooltipProvider>,
    );

    expect(sessions).toHaveLength(1);
    expect(sessions[0].method).toBe("canvas.subscribe");
    expect(sessions[0].params).toEqual({
      epicId: "epic-1",
      artifactId: "art-1",
    });
    act(() => sessions[0].emit(canvasSnapshot("Project flow", false)));

    const boardId = "board:boards/overview.html";
    const noteId = "note:n1";
    expect(node(boardId).selected).toBe(false);
    expect(node(noteId).selected).toBe(false);
    selectNodes([boardId, noteId]);
    expect(node(boardId).selected).toBe(true);
    expect(node(noteId).selected).toBe(true);

    fireEvent.doubleClick(
      screen.getByText("overview", {
        selector: "[data-canvas-board-handle] span",
      }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Board name" }), {
      target: { value: "Interrupted title" },
    });
    act(() => sessions[0].transition("reconnecting", "held", null));
    expect(sessions).toHaveLength(1);
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(node(boardId).selected).toBe(false);
    expect(node(noteId).selected).toBe(false);

    act(() => sessions[0].emit(canvasSnapshot("Straggler snapshot", false)));
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(node(boardId).selected).toBe(false);
    expect(node(noteId).selected).toBe(false);

    mountedStore().moveItems(
      [{ boardPath: "boards/overview.html", x: 45, y: 55 }],
      [],
    );
    expect(sessions[0].sent).toHaveLength(0);

    act(() => sessions[0].transition("open", "continued", null));
    expect(sessions).toHaveLength(1);
    expect(mountedStore().getSnapshot().readOnly).toBe(false);
    expect(node(boardId).selected).toBe(true);
    expect(node(noteId).selected).toBe(true);

    expect(node(boardId).data.board?.title).toBe("Interrupted title");
    expect(sessions[0].sent).toMatchObject([
      {
        kind: "setBoardMetadata",
        boardPath: "boards/overview.html",
        patch: { title: "Interrupted title" },
      },
    ]);
  });
  it("sends each note edit once after two short attachment losses", () => {
    const { client, sessions } = createCanvasStreamClient();
    render(
      <TooltipProvider>
        <LiveEditor client={client} />
      </TooltipProvider>,
    );
    const session = sessions[0];
    act(() => session.emit(canvasSnapshot("Project flow", false)));

    const editNote = (text: string) => {
      fireEvent.doubleClick(
        screen.getByRole("button", { name: "Edit sticky note" }),
      );
      const editor = screen.getByRole("textbox", { name: "Sticky note text" });
      fireEvent.change(editor, { target: { value: text } });
      return editor;
    };

    const firstEditor = editNote("First unsent note");
    act(() => session.setHostAttached(false));
    expect(
      screen.queryByRole("textbox", { name: "Sticky note text" }),
    ).toBeNull();
    expect(screen.getByText("First unsent note")).toBeTruthy();
    fireEvent.blur(firstEditor);
    expect(session.sent).toEqual([]);

    act(() => session.setHostAttached(true));
    expect(screen.getByText("First unsent note")).toBeTruthy();
    expect(session.sent).toMatchObject([
      {
        kind: "updateNote",
        noteId: "n1",
        patch: { text: "First unsent note" },
        auto: false,
      },
    ]);

    const secondEditor = editNote("Second unsent note");
    act(() => {
      session.setHostAttached(false);
      fireEvent.blur(secondEditor);
    });
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    expect(
      screen.queryByRole("textbox", { name: "Sticky note text" }),
    ).toBeNull();
    expect(screen.getByText("Second unsent note")).toBeTruthy();
    expect(session.sent).toHaveLength(1);

    act(() => session.setHostAttached(true));
    expect(mountedStore().getSnapshot().readOnly).toBe(false);
    expect(screen.getByText("Second unsent note")).toBeTruthy();
    expect(session.sent).toMatchObject([
      {
        kind: "updateNote",
        noteId: "n1",
        patch: { text: "First unsent note" },
        auto: false,
      },
      {
        kind: "updateNote",
        noteId: "n1",
        patch: { text: "Second unsent note" },
        auto: false,
      },
    ]);
    expect(sessions).toHaveLength(1);
  });

  it("does not clear a collaborator's text when an untouched note resumes after reset", () => {
    const { client, sessions } = createCanvasStreamClient();
    render(
      <TooltipProvider>
        <LiveEditor client={client} />
      </TooltipProvider>,
    );
    const session = sessions[0];
    const emitNote = (text: string | undefined) => {
      const frame = canvasSnapshot("Project flow", false);
      if (frame.kind !== "snapshot")
        throw new Error("Expected canvas snapshot");
      if (text === undefined) delete frame.snapshot.notes.n1.text;
      else frame.snapshot.notes.n1.text = text;
      session.emit(frame);
    };
    const edit = () => {
      fireEvent.doubleClick(
        screen.getByRole("button", { name: "Edit sticky note" }),
      );
      return screen.getByRole("textbox", { name: "Sticky note text" });
    };

    act(() => emitNote(undefined));
    const untouched = edit();
    expect(untouched).toHaveProperty("value", "");
    expect(document.activeElement).toBe(untouched);
    act(() => session.setHostAttached(false));
    expect(session.sent).toEqual([]);

    act(() => {
      session.transition("reconnecting", null, null);
      session.setHostAttached(true);
      session.transition("open", null, null);
    });
    expect(mountedStore().getSnapshot().readOnly).toBe(true);
    act(() => emitNote("Ready"));
    expect(session.sent).toEqual([]);
    expect(screen.getByText("Ready")).toBeTruthy();

    const editor = edit();
    expect(editor).toHaveProperty("value", "Ready");
    fireEvent.change(editor, { target: { value: "" } });
    fireEvent.blur(editor);
    expect(session.sent).toMatchObject([
      { kind: "updateNote", noteId: "n1", patch: { text: "" }, auto: false },
    ]);
  });
});

// The only changed dependency is outside this consumer. Fail on any import.
vi.mock("motion-dom", () => {
  throw new Error("STOP: Motion projection dependency reached");
});

function CloseTask() {
  const dialog = useUnsyncedCloseDialog();
  const tab: HeaderTab = {
    kind: "epic",
    id: "tab-1",
    epicId: "epic-1",
    hostId: null,
    name: "Canvas",
    route: "/epics/epic-1/tab-1",
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
    appearance: null,
  };
  return (
    <>
      {dialog.dialog}
      <button
        type="button"
        onClick={() =>
          dialog.promptOrConfirm(tab, () =>
            discardEpicDeviceCopyOnClose("epic-1", tab.id),
          )
        }
      >
        Close task
      </button>
    </>
  );
}

it("protects a detached canvas note on active quit and tab close before reconnect", async () => {
  const epicId = "epic-1";
  const registry = getOpenEpicRegistry();
  const handle = openStoreForTest({
    epicId,
    userId: "editor-one",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  registry.acquireMounted(epicId, () => handle);
  type Row = { readonly epicId: string; readonly isDirty: boolean };
  type Request = { requestId: string; reviewOnly: true };
  const request: { send: ((input: Request) => void) | null } = { send: null };
  const replies = new Map<string, (rows: readonly Row[]) => void>();
  vi.stubGlobal("runnerHost", {
    appLifecycle: {
      setUnsyncedEditsSnapshot: () => Promise.resolve(),
      onQuitRequested: () => ({ dispose: () => undefined }),
      respondToQuitRequest: () => Promise.resolve(),
      onGetFreshUnsyncedSnapshot: (send: (input: Request) => void) => {
        request.send = send;
        return {
          dispose: () => {
            request.send = null;
          },
        };
      },
      respondFreshUnsyncedSnapshot: (reply: {
        requestId: string;
        snapshot: readonly Row[];
      }) => {
        replies.get(reply.requestId)?.(reply.snapshot);
        return Promise.resolve();
      },
    },
  });
  const active = async (requestId: string) => {
    if (!request.send) throw new Error("No active exit bridge");
    const reply = Promise.withResolvers<readonly Row[]>();
    replies.set(requestId, reply.resolve);
    request.send({ requestId, reviewOnly: true });
    return (await reply.promise).filter(
      (row) => row.epicId === epicId && row.isDirty,
    ).length;
  };
  let tileNumber = 0;
  const interrupt = (
    draft: string,
    field: "note" | "board",
    mode: "detach" | "close" | "untouched",
  ) => {
    const { client, sessions } = createCanvasStreamClient();
    const instance = "canvas-tile-" + String(++tileNumber);
    const editor = render(
      <EpicViewTabContext.Provider value="tab-1">
        <TooltipProvider>
          <LiveEditor client={client} editorId={instance} />
        </TooltipProvider>
      </EpicViewTabContext.Provider>,
    );
    const session = sessions[0];
    act(() => session.emit(canvasSnapshot("Project flow", false)));
    const store = mountedStore();
    expect(store.getSnapshot().readOnly).toBe(false);
    const visible = () =>
      field === "note"
        ? store.getLatestLayout().notes.n1.text
        : store.getLatestLayout().boards["boards/overview.html"].title;
    const original = visible();
    fireEvent.doubleClick(
      field === "note"
        ? screen.getByRole("button", { name: "Edit sticky note" })
        : screen.getByText("overview", {
            selector: "[data-canvas-board-handle] span",
          }),
    );
    const input = screen.getByRole("textbox", {
      name: field === "note" ? "Sticky note text" : "Board name",
    });
    expect(document.activeElement).toBe(input);
    expect(original).not.toBe(draft);
    if (mode !== "untouched")
      fireEvent.change(input, { target: { value: draft } });
    const blurred = vi.fn();
    input.addEventListener("blur", blurred);
    act(() => {
      if (mode === "close") session.transition("closed", null, null);
      else if (field === "note") session.setHostAttached(false);
      else session.transition("reconnecting", "held", null);
    });
    expect(blurred).toHaveBeenCalledOnce();
    expect(store.getSnapshot().readOnly).toBe(true);
    expect(visible()).toBe(mode === "untouched" ? original : draft);
    if (mode !== "untouched" && field === "note")
      expect(screen.getByText(draft)).toBeTruthy();
    expect(session.sent).toHaveLength(0);
    return { store, session, editor, original, visible, instance };
  };
  try {
    await handle.flush();
    render(
      <>
        <QuitInterceptBridge />
        <CloseTask />
      </>,
    );
    expect(registry.peek(epicId)).toBe(handle);
    expect(await active("clean")).toBe(0);
    expect(epicHasUnsyncedEdits(epicId)).toBe(false);

    const discard = interrupt("Explicitly discarded", "note", "detach");
    if (!discard.store.discardPendingText) throw new Error("Missing discard");
    act(() => discard.store.discardPendingText?.());
    expect(discard.store.getLatestLayout().notes.n1.text).toBe(
      discard.original,
    );
    expect(discard.session.sent).toHaveLength(0);
    expect(await active("discarded")).toBe(0);
    discard.editor.unmount();

    const draft = "Unsent before exit";
    const { store, session, editor } = interrupt(draft, "note", "detach");
    const activeRows = await active("changed");
    const tabHeld = epicHasUnsyncedEdits(epicId);
    expect(session.hostAttached).toBe(false);
    expect(session.sent).toHaveLength(0);
    expect(store.getLatestLayout().notes.n1.text).toBe(draft);
    expect({ activeRows, tabHeld }).toEqual({ activeRows: 1, tabHeld: true });
    expect(epicHoldsUnsavedDraft(epicId)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close task" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));
    expect(store.getLatestLayout().notes.n1.text).toBe(draft);
    expect(await active("cancelled")).toBe(1);
    editor.unmount();
    expect(session.closed).toBe(false);
    expect(store.getLatestLayout().notes.n1.text).toBe(draft);
    expect(await active("after-unmount")).toBe(1);
    expect(session.sent).toHaveLength(0);
    act(() => session.setHostAttached(true));
    expect(session.sent).toMatchObject([
      { kind: "updateNote", noteId: "n1", patch: { text: draft }, auto: false },
    ]);
    expect(await active("sent")).toBe(1);
    const receipt = canvasSnapshot("Project flow", false);
    if (receipt.kind !== "snapshot") throw new Error("No snapshot");
    act(() => session.emit(receipt));
    expect(await active("unrelated")).toBe(1);
    act(() =>
      session.emit({
        ...receipt,
        revision: 2,
        snapshot: {
          ...receipt.snapshot,
          notes: { n1: { ...receipt.snapshot.notes.n1, text: draft } },
        },
      }),
    );
    expect(session.sent).toHaveLength(1);
    expect(session.closed).toBe(true);
    expect(session.attachmentListenerCount()).toBe(0);
    expect(await active("settled")).toBe(0);
    expect(epicHoldsUnsavedDraft(epicId)).toBe(false);

    const title = interrupt("Title to keep", "board", "detach");
    expect(epicHasUnsyncedEdits(epicId)).toBe(true);
    expect(await active("board")).toBe(1);
    act(() => title.session.transition("open", "continued", null));
    expect(title.session.sent).toMatchObject([
      {
        kind: "setBoardMetadata",
        boardPath: "boards/overview.html",
        patch: { title: "Title to keep" },
      },
    ]);
    act(() =>
      title.session.emit({
        ...receipt,
        revision: 2,
        snapshot: {
          ...receipt.snapshot,
          boards: {
            "boards/overview.html": {
              ...receipt.snapshot.boards["boards/overview.html"],
              title: "Title to keep",
            },
          },
        },
      }),
    );
    expect(title.session.sent).toHaveLength(1);
    expect(epicHasUnsyncedEdits(epicId)).toBe(false);
    title.editor.unmount();

    const discarded = interrupt("Discard me", "board", "detach");
    fireEvent.click(screen.getByRole("button", { name: "Close task" }));
    fireEvent.click(screen.getByRole("button", { name: "Close anyway" }));
    expect(discarded.visible()).toBe(discarded.original);
    act(() => discarded.session.transition("open", "continued", null));
    expect(discarded.session.sent).toHaveLength(0);
    expect(await active("after-discard")).toBe(0);
    discarded.editor.unmount();

    const separate = interrupt("Separate registry discard", "note", "detach");
    act(() => drainEpicUnsyncedEdits(epicId));
    expect(separate.visible()).toBe(separate.original);
    expect(epicHasUnsyncedEdits(epicId)).toBe(false);
    separate.editor.unmount();

    const first = interrupt("First editor", "note", "detach");
    first.editor.unmount();
    const second = interrupt("Second editor", "note", "detach");
    act(() => second.store.discardPendingText?.());
    expect(first.visible()).toBe("First editor");
    expect(await active("other-editor")).toBe(1);
    act(() => discardEpicDeviceCopy(epicId));
    expect(first.session.closed).toBe(true);
    expect(epicHasUnsyncedEdits(epicId)).toBe(false);
    second.editor.unmount();

    const revoked = interrupt("Former owner", "note", "detach");
    revoked.editor.unmount();
    act(() => {
      revoked.session.emit(canvasSnapshot("Viewer", true));
      revoked.session.setHostAttached(true);
    });
    expect(revoked.session.sent).toHaveLength(0);
    expect(epicHasUnsyncedEdits(epicId)).toBe(false);

    const deleted = interrupt("Deleted while detached", "note", "detach");
    act(() => {
      deleted.session.emit({
        ...receipt,
        snapshot: { ...receipt.snapshot, notes: {} },
      });
      deleted.session.setHostAttached(true);
    });
    expect(deleted.session.sent).toHaveLength(0);
    expect(epicHasUnsyncedEdits(epicId)).toBe(false);
    deleted.editor.unmount();

    const untouched = interrupt("No change", "note", "untouched");
    expect(await active("untouched")).toBe(0);
    untouched.editor.unmount();
    const closedTitle = interrupt("Closed title", "board", "close");
    expect(await active("terminal-blur")).toBe(1);
    closedTitle.editor.unmount();
    expect(epicHasUnsyncedEdits(epicId)).toBe(true);
    act(() => discardEpicDeviceCopy(epicId));
    expect(closedTitle.session.sent).toHaveLength(0);
    expect(await active("terminal-discard")).toBe(0);

    const held = interrupt("Rebound draft", "note", "detach");
    held.editor.unmount();
    act(() => held.session.transition("closed", null, null));
    expect(held.visible()).toBe("Rebound draft");
    expect(await active("closed-after-detach")).toBe(1);
    const replace = (userId: string) => {
      const previous = registry.peek(epicId);
      if (!previous) throw new Error("Missing session");
      const successor = openStoreForTest({
        epicId,
        userId,
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      act(() => {
        expect(
          registry.replaceMounted(epicId, previous, successor, {
            hostStamp: previous.hostId,
            ownerIdentityKey: "owner-one",
          }),
        ).toBe(true);
      });
      return successor;
    };
    const startReplacement = (instance: string, owner: string) => {
      const { client, sessions } = createCanvasStreamClient();
      const view = render(
        <EpicViewTabContext.Provider value="tab-1">
          <TooltipProvider>
            <LiveEditor client={client} editorId={instance} owner={owner} />
          </TooltipProvider>
        </EpicViewTabContext.Provider>,
      );
      const stream = sessions[0];
      expect(stream.sent).toHaveLength(0);
      return { view, stream };
    };
    const reopen = (instance: string, owner: string) => {
      const replacement = startReplacement(instance, owner);
      act(() => replacement.stream.emit(receipt));
      return replacement;
    };
    replace("another-user");
    const stranger = reopen(held.instance, "owner-one");
    expect(stranger.stream.sent).toHaveLength(0);
    stranger.view.unmount();
    replace("editor-one");
    const other = reopen("other-tile", "owner-one");
    expect(other.stream.sent).toHaveLength(0);
    other.view.unmount();
    const rotated = reopen(held.instance, "owner-two");
    expect(rotated.stream.sent).toHaveLength(0);
    rotated.view.unmount();
    expect(await active("unrelated")).toBe(1);
    const restored = reopen(held.instance, "owner-one");
    expect(held.session.sent).toHaveLength(0);
    expect(held.session.closed).toBe(true);
    expect(restored.stream.sent).toMatchObject([
      { kind: "updateNote", noteId: "n1", patch: { text: "Rebound draft" } },
    ]);
    expect(mountedStore().getLatestLayout().notes.n1.text).toBe(
      "Rebound draft",
    );
    expect(await active("before-echo")).toBe(1);
    act(() =>
      restored.stream.emit({
        ...receipt,
        revision: 3,
        snapshot: {
          ...receipt.snapshot,
          notes: {
            n1: { ...receipt.snapshot.notes.n1, text: "Rebound draft" },
          },
        },
      }),
    );
    expect(restored.stream.sent).toHaveLength(1);
    expect(await active("after-echo")).toBe(0);
    restored.view.unmount();

    const previousNote = interrupt("Must not overwrite", "note", "detach");
    previousNote.editor.unmount();
    act(() => previousNote.session.transition("closed", null, null));
    replace("editor-one");
    const unrelated = startReplacement("different-tile", "owner-one");
    act(() => unrelated.stream.emit({ ...receipt, readOnly: true }));
    unrelated.view.unmount();
    expect(previousNote.visible()).toBe("Must not overwrite");
    expect(await active("unrelated-viewer")).toBe(1);
    const viewer = startReplacement(previousNote.instance, "owner-one");
    act(() => viewer.stream.transition("reconnecting", null, null));
    expect(await active("no-successor-layout")).toBe(1);
    act(() => viewer.stream.transition("open", null, null));
    expect(previousNote.visible()).toBe("Must not overwrite");
    const peerUpdate = {
      ...receipt,
      revision: 5,
      snapshot: {
        ...receipt.snapshot,
        notes: {
          n1: { ...receipt.snapshot.notes.n1, text: "Newer peer text" },
        },
      },
    };
    act(() => viewer.stream.emit({ ...peerUpdate, readOnly: true }));
    expect(await active("successor-viewer")).toBe(0);
    expect(epicHasUnsyncedEdits(epicId)).toBe(false);
    expect(epicHoldsUnsavedDraft(epicId)).toBe(false);
    expect(previousNote.session.closed).toBe(true);
    act(() =>
      viewer.stream.emit({ ...peerUpdate, revision: 6, readOnly: false }),
    );
    expect(mountedStore().getSnapshot().readOnly).toBe(false);
    expect(mountedStore().getLatestLayout().notes.n1.text).toBe(
      "Newer peer text",
    );
    expect(previousNote.session.sent).toHaveLength(0);
    expect(viewer.stream.sent).toHaveLength(0);
    expect(await active("successor-writable")).toBe(0);
    viewer.view.unmount();

    const oldTitle = interrupt("Retired title", "board", "detach");
    oldTitle.editor.unmount();
    act(() => oldTitle.session.transition("closed", null, null));
    const successorTask = replace("editor-one");
    const editorAfterLoss = startReplacement(oldTitle.instance, "owner-one");
    act(() => successorTask.store.setState({ accessLost: true }));
    expect(await active("successor-task-loss")).toBe(0);
    expect(oldTitle.session.closed).toBe(true);
    act(() => successorTask.store.setState({ accessLost: false }));
    act(() => editorAfterLoss.stream.emit(receipt));
    expect(editorAfterLoss.stream.sent).toHaveLength(0);
    expect(oldTitle.session.sent).toHaveLength(0);
    editorAfterLoss.view.unmount();

    const heldBoard = interrupt("Rebound title", "board", "detach");
    heldBoard.editor.unmount();
    const successor = replace("editor-one");
    act(() => heldBoard.session.transition("open", "continued", null));
    expect(heldBoard.session.sent).toHaveLength(0);
    const rebound = reopen(heldBoard.instance, "owner-one");
    expect(rebound.stream.sent).toMatchObject([
      {
        kind: "setBoardMetadata",
        boardPath: "boards/overview.html",
        patch: { title: "Rebound title" },
      },
    ]);
    expect(
      mountedStore().getLatestLayout().boards["boards/overview.html"].title,
    ).toBe("Rebound title");
    act(() =>
      rebound.stream.emit({
        ...receipt,
        revision: 4,
        snapshot: {
          ...receipt.snapshot,
          boards: {
            "boards/overview.html": {
              ...receipt.snapshot.boards["boards/overview.html"],
              title: "Rebound title",
            },
          },
        },
      }),
    );
    expect(rebound.stream.sent).toHaveLength(1);
    expect(heldBoard.session.closed).toBe(true);
    expect(await active("title-echo")).toBe(0);
    rebound.view.unmount();
    const denied = interrupt("Lost access", "board", "detach");
    denied.editor.unmount();
    act(() => successor.store.setState({ accessLost: true }));
    act(() => denied.session.transition("open", "continued", null));
    expect(denied.session.sent).toHaveLength(0);
    expect(denied.session.closed).toBe(true);
    expect(await active("access-lost")).toBe(0);
    replace("editor-one");
    const signedOut = interrupt("Prior viewer", "board", "detach");
    signedOut.editor.unmount();
    act(() => registry.disposeAll());
    act(() => signedOut.session.transition("open", "continued", null));
    expect(signedOut.session.sent).toHaveLength(0);
    expect(signedOut.session.closed).toBe(true);
    expect(await active("auth-boundary")).toBe(0);
  } finally {
    cleanup();
    vi.unstubAllGlobals();
    registry.disposeAll();
  }
});
