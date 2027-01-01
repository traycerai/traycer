import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useDraggable } from "@dnd-kit/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { ComposerAttachmentDropZone } from "@/components/chat/composer/composer-attachment-drop-zone";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "@/components/chat/composer/picker/composer-picker-store";
import {
  ARTIFACT_TAB_DND_TYPE,
  TERMINAL_TILE_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const { snapCenterToCursorSpy } = vi.hoisted(() => ({
  snapCenterToCursorSpy: vi.fn(),
}));

vi.mock("@dnd-kit/modifiers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/modifiers")>();
  return {
    ...actual,
    snapCenterToCursor: (
      args: Parameters<typeof actual.snapCenterToCursor>[0],
    ) => {
      snapCenterToCursorSpy(args.active?.data.current?.kind);
      return actual.snapCenterToCursor(args);
    },
  };
});

const VIEW_TAB_ID = "view-1";
const TARGET_HOST_ID = "host-1";

const FILE_SOURCE: EpicCanvasDragSourceData = {
  kind: WORKSPACE_FILE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: VIEW_TAB_ID,
  ref: {
    id: "file-tab",
    instanceId: "file-instance",
    type: "workspace-file",
    name: "app.ts",
    hostId: "host-1",
    workspacePath: "/repo",
    filePath: "src/app.ts",
  },
};

const TERMINAL_SOURCE: EpicCanvasDragSourceData = {
  kind: TERMINAL_TILE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: VIEW_TAB_ID,
  tile: {
    id: "terminal-1",
    instanceId: "terminal-instance",
    type: "terminal",
    name: "Terminal",
    titleSource: "default",
    hostId: "host-1",
    cwd: "/repo",
  },
};

afterEach(() => {
  cleanup();
  snapCenterToCursorSpy.mockClear();
  useEpicDndStore.getState().dragEnded();
});

describe("ComposerAttachmentDropZone root DnD contract", () => {
  it("drags a workspace file through RootDndProvider into the real editor", async () => {
    const { handleRef, source, target } = await renderHarness(
      FILE_SOURCE,
      null,
      ON_SCREEN,
    );

    await dragToTarget(source, target, true);

    await waitFor(() => {
      const nodes = handleRef.current?.getJSON().content?.[0]?.content ?? [];
      expect(nodes[0]).toMatchObject({
        type: "mention",
        attrs: {
          contextType: "file",
          path: "src/app.ts",
          absolutePath: "/repo/src/app.ts",
        },
      });
      expect(nodes[1]).toEqual({ type: "text", text: " " });
    });
    expect(snapCenterToCursorSpy).toHaveBeenCalledWith(WORKSPACE_FILE_DND_TYPE);
  });

  it("keeps raw terminals out while applying the shared overlay modifier", async () => {
    const { handleRef, source, target } = await renderHarness(
      TERMINAL_SOURCE,
      null,
      ON_SCREEN,
    );

    await dragToTarget(source, target, false);

    expect(handleRef.current?.isEmpty()).toBe(true);
    expect(snapCenterToCursorSpy).toHaveBeenCalledWith(TERMINAL_TILE_DND_TYPE);
  });

  it("keeps paths from another host out of a tab-bound composer", async () => {
    const { handleRef, source, target } = await renderHarness(
      {
        ...FILE_SOURCE,
        ref: { ...FILE_SOURCE.ref, hostId: "host-2" },
      },
      null,
      ON_SCREEN,
    );

    await dragToTarget(source, target, false);

    expect(handleRef.current?.isEmpty()).toBe(true);
  });
});

/** Whether the box's tab is the front one of its pane, and its pane is on screen. */
interface BoxVisibility {
  readonly tabSelected: boolean;
  readonly paneVisible: boolean;
}

const ON_SCREEN: BoxVisibility = { tabSelected: true, paneVisible: true };

const PANE_ID = "pane-1";
const FILE_TAB_ID = "tab-file";
const OWN_CHAT_TAB_ID = "tab-own-chat";
const OWN_CHAT_ID = "chat-own";

function tabSource(
  tabId: string,
  isPreview: boolean,
): EpicCanvasDragSourceData {
  return {
    kind: ARTIFACT_TAB_DND_TYPE,
    epicId: "epic-1",
    viewTabId: VIEW_TAB_ID,
    sourceGroupId: PANE_ID,
    tabId,
    isPreview,
  };
}

/** One pane of two tabs, a file and the box's own chat, `previewTabId` shown as a preview. */
function seedPane(previewTabId: string): void {
  const tiles: ReadonlyArray<EpicCanvasTileRef> = [
    {
      id: "file-1",
      instanceId: FILE_TAB_ID,
      type: "workspace-file",
      name: "app.ts",
      hostId: TARGET_HOST_ID,
      workspacePath: "/repo",
      filePath: "src/app.ts",
    },
    {
      id: OWN_CHAT_ID,
      instanceId: OWN_CHAT_TAB_ID,
      type: "chat",
      name: "Builder",
      hostId: TARGET_HOST_ID,
    },
  ];
  useEpicCanvasStore.setState((state) => ({
    // The store ignores a change to a tab it does not hold.
    tabsById: {
      ...state.tabsById,
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: "epic-1", name: "Task" },
    },
    canvasByTabId: {
      ...state.canvasByTabId,
      [VIEW_TAB_ID]: {
        activePaneId: PANE_ID,
        root: {
          kind: "pane",
          id: PANE_ID,
          tabInstanceIds: tiles.map((tile) => tile.instanceId),
          activeTabId: previewTabId,
          previewTabId,
          activationHistory: [previewTabId],
        },
        tilesByInstanceId: Object.fromEntries(
          tiles.map((tile) => [tile.instanceId, tile] as const),
        ),
        sizesByGroupId: {},
      },
    },
  }));
}

function paneState(): {
  readonly tabs: ReadonlyArray<string>;
  readonly previewTabId: string | null;
} {
  const root = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root;
  if (root === undefined || root === null || root.kind !== "pane") {
    throw new Error("expected one pane");
  }
  return { tabs: root.tabInstanceIds, previewTabId: root.previewTabId };
}

describe("a canvas tab dropped on a message box", () => {
  it("stays a preview tab when the box takes it as a mention", async () => {
    seedPane(FILE_TAB_ID);
    const { handleRef, source, target } = await renderHarness(
      tabSource(FILE_TAB_ID, true),
      OWN_CHAT_ID,
      ON_SCREEN,
    );

    await dragToTarget(source, target, true);

    await waitFor(() => {
      const nodes = handleRef.current?.getJSON().content?.[0]?.content ?? [];
      expect(nodes[0]).toMatchObject({
        type: "mention",
        attrs: { contextType: "file", path: "src/app.ts" },
      });
    });
    expect(paneState()).toEqual({
      tabs: [FILE_TAB_ID, OWN_CHAT_TAB_ID],
      previewTabId: FILE_TAB_ID,
    });
  });

  it("is swallowed on its own chat's box: no overlay, no chip, no move, and a preview tab stays a preview", async () => {
    seedPane(OWN_CHAT_TAB_ID);
    const { handleRef, source, target } = await renderHarness(
      tabSource(OWN_CHAT_TAB_ID, true),
      OWN_CHAT_ID,
      ON_SCREEN,
    );

    await dragToTarget(source, target, false);

    expect(handleRef.current?.isEmpty()).toBe(true);
    expect(paneState()).toEqual({
      tabs: [FILE_TAB_ID, OWN_CHAT_TAB_ID],
      previewTabId: OWN_CHAT_TAB_ID,
    });
  });
});

describe("a box whose chat is not on screen", () => {
  it.each([
    [
      "is not the front tab of its pane",
      { tabSelected: false, paneVisible: true },
    ],
    [
      "sits in a pane that is not on screen",
      { tabSelected: true, paneVisible: false },
    ],
  ])("takes no drop while its tab %s", async (_case, visibility) => {
    const { handleRef, source, target } = await renderHarness(
      FILE_SOURCE,
      null,
      visibility,
    );

    await dragToTarget(source, target, false);

    expect(handleRef.current?.isEmpty()).toBe(true);
  });

  it("takes the same drop once its tab is in front", async () => {
    const { handleRef, source, target } = await renderHarness(
      FILE_SOURCE,
      null,
      ON_SCREEN,
    );

    await dragToTarget(source, target, true);

    await waitFor(() => {
      expect(handleRef.current?.isEmpty()).toBe(false);
    });
  });

  it("stops showing its overlay when the drag resting over it is marked stale, with no pointer movement", async () => {
    const { source, target } = await renderHarness(
      FILE_SOURCE,
      null,
      ON_SCREEN,
    );
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(
      rect(200, 0, 400, 100),
    );
    act(() => {
      fireEvent.pointerDown(source, {
        pointerId: 1,
        isPrimary: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      });
    });
    for (const clientX of [30, 300]) {
      act(() => {
        fireEvent.pointerMove(source, {
          isPrimary: true,
          pointerId: 1,
          clientX,
          clientY: 20,
        });
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText("Drop to attach")).not.toBeNull();

    act(() => useEpicDndStore.getState().activeSourceStaleChanged(true));

    expect(screen.queryByText("Drop to attach")).toBeNull();
    act(() => {
      fireEvent.pointerUp(source, {
        isPrimary: true,
        pointerId: 1,
        clientX: 300,
        clientY: 20,
      });
    });
  });
});

async function renderHarness(
  sourceData: EpicCanvasDragSourceData,
  chatId: string | null,
  visibility: BoxVisibility,
): Promise<{
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly source: HTMLElement;
  readonly target: HTMLElement;
}> {
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const rootRoute = createRootRoute({
    component: () => (
      <Harness
        source={sourceData}
        handleRef={handleRef}
        chatId={chatId}
        visibility={visibility}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => {
    expect(handleRef.current?.isReady()).toBe(true);
  });
  const source = screen.getByTestId("drag-source");
  const target = screen.getByTestId("drop-target").parentElement;
  if (target === null) throw new Error("Expected composer drop-zone wrapper");
  return { handleRef, source, target };
}

/**
 * The root DnD provider reads the app's query client (an RPC-committed
 * sidebar reparent invalidates the moved row's record query), so the harness
 * supplies one the way the app shell does.
 */
const queryClient = new QueryClient();

function Harness(props: {
  readonly source: EpicCanvasDragSourceData;
  readonly chatId: string | null;
  readonly visibility: BoxVisibility;
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
}): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RootDndProvider>
        <DragSource source={props.source} />
        <EditorDropTarget
          handleRef={props.handleRef}
          chatId={props.chatId}
          visibility={props.visibility}
        />
      </RootDndProvider>
    </QueryClientProvider>
  );
}

function DragSource(props: {
  readonly source: EpicCanvasDragSourceData;
}): ReactNode {
  const { listeners, setNodeRef } = useDraggable({
    id: "drag-source",
    data: props.source,
  });
  return (
    <button ref={setNodeRef} data-testid="drag-source" {...listeners}>
      drag
    </button>
  );
}

function EditorDropTarget({
  handleRef,
  chatId,
  visibility,
}: {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly chatId: string | null;
  readonly visibility: BoxVisibility;
}): ReactNode {
  const [pickerStore] = useState<ComposerPickerStore>(() =>
    createComposerPickerStore(),
  );
  const setHandle = (handle: ComposerPromptEditorHandle | null): void => {
    handleRef.current = handle;
  };
  return (
    <TabBodySelectedContext value={visibility.tabSelected}>
      <PaneVisibilityContext value={visibility.paneVisible}>
        <ComposerAttachmentDropZone
          viewTabId={VIEW_TAB_ID}
          hostId={TARGET_HOST_ID}
          chatId={chatId}
          mentionRoots={[]}
          editorRef={handleRef}
        >
          {/* The editor itself stays on screen; only the box's drop zone is asked. */}
          <TabBodySelectedContext value>
            <PaneVisibilityContext value>
              <div data-testid="drop-target">
                <ComposerPromptEditor
                  ref={setHandle}
                  initialContent={emptyContent()}
                  initialSelection={null}
                  pickerStore={pickerStore}
                  placeholder="test"
                  editorClassName={undefined}
                  isActive={false}
                  disabled={false}
                  slashProviderId="claude"
                  hasPastedImageBytes={null}
                  ingestPastedComposerImages={null}
                  stabilizeImageAttachmentCaret={false}
                  onDocumentChange={() => undefined}
                  onSelectionChange={() => undefined}
                  onSubmit={() => undefined}
                  onPaste={() => undefined}
                  onDragOver={() => undefined}
                  onDrop={() => undefined}
                  onKeyDown={undefined}
                  onFocus={() => undefined}
                  onBlur={() => undefined}
                  onEditorReady={null}
                />
              </div>
            </PaneVisibilityContext>
          </TabBodySelectedContext>
        </ComposerAttachmentDropZone>
      </PaneVisibilityContext>
    </TabBodySelectedContext>
  );
}

async function dragToTarget(
  source: HTMLElement,
  target: HTMLElement,
  expectAttachmentOverlay: boolean,
): Promise<void> {
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(
    rect(200, 0, 400, 100),
  );
  act(() => {
    fireEvent.pointerDown(source, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 10,
      clientY: 10,
    });
  });
  act(() => {
    fireEvent.pointerMove(source, {
      isPrimary: true,
      pointerId: 1,
      clientX: 30,
      clientY: 10,
    });
  });
  act(() => {
    fireEvent.pointerMove(source, {
      isPrimary: true,
      pointerId: 1,
      clientX: 300,
      clientY: 20,
    });
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByText("Drop to attach") !== null).toBe(
    expectAttachmentOverlay,
  );
  act(() => {
    fireEvent.pointerUp(source, {
      isPrimary: true,
      pointerId: 1,
      clientX: 300,
      clientY: 20,
    });
  });
}

function rect(left: number, top: number, right: number, bottom: number) {
  return {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  };
}

function emptyContent(): JsonContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}
