/**
 * A task panel row dragged onto a message box, through the real root drag
 * provider, the real composer drop zone and the real editor, against a real
 * open task in the registry: the row's own payload, kept from drag start
 * while the row unmounts, and the slot that keeps it cleared at the end of
 * every gesture.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useDndContext, type Active } from "@dnd-kit/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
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
  SIDEBAR_NODE_DND_TYPE,
  readComposerAttachmentDropTargetData,
  type ChatNameJump,
  type ComposerAttachmentDropTargetData,
  type EpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { LONG_PRESS_MS } from "@/components/epic-canvas/sidebar/use-row-menu-press";
import { readActiveDragSource } from "@/components/epic-canvas/dnd/root-dnd-collision";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  OpenChatRowsContext,
  type OpenChatRows,
} from "@/providers/open-chat-rows-context";
import type { OpenedChatRow, TaskChatRow } from "../task-bots-model";
import {
  useTaskChatNameDrag,
  useTaskPanelChatDrag,
} from "../use-task-panel-chat-drag";

const touch = vi.hoisted(() => ({ pointer: false }));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => touch.pointer,
}));

const EPIC_ID = "epic-panel-drag";
const VIEW_TAB_ID = "view-1";
const HOST_ID = "host-1";
const OWNER_ID = "user-1";
const BOT_ID = "bot-1";
const THREAD_ID = "thread-1";

function taskChatRow(
  id: string,
  title: string,
  threadOf: string | null,
): TaskChatRow {
  return {
    id,
    title,
    parentId: null,
    parentKind: "none",
    threadOf,
    chatKind: threadOf === null ? "bot" : "thread",
    appearance: undefined,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    userId: OWNER_ID,
    starterUserId: null,
    pendingMove: false,
  };
}

const BOT_ROW = taskChatRow(BOT_ID, "Builder", null);
const THREAD_ROW: OpenedChatRow = {
  ...taskChatRow(THREAD_ID, "Fix the login", BOT_ID),
  publishedChatId: "thread-1-carried-on",
};

afterEach(() => {
  cleanup();
  coolAllEpics();
  messageBoxHostId = HOST_ID;
  rowsAhead = false;
  touch.pointer = false;
  useEpicDndStore.getState().dragEnded();
});

/** What the harness lets a test change while a drag is in flight. */
interface HarnessControls {
  readonly unmountRow: (chatId: string) => void;
}

interface Harness {
  readonly editor: { readonly current: ComposerPromptEditorHandle | null };
  readonly target: {
    readonly current: ComposerAttachmentDropTargetData | null;
  };
  readonly controls: HarnessControls;
}

/**
 * What the mounted harness hands the test: written from its effects and ref
 * callbacks, never during render.
 */
const mounted: {
  editor: ComposerPromptEditorHandle | null;
  target: ComposerAttachmentDropTargetData | null;
  lastActiveId: string | null;
  unmountRow: (chatId: string) => void;
} = {
  editor: null,
  target: null,
  lastActiveId: null,
  unmountRow: () => undefined,
};

function keptSourceForLastActive(): EpicCanvasDragSourceData | null {
  if (mounted.lastActiveId === null) return null;
  const emptyActive: Active = {
    id: mounted.lastActiveId,
    data: { current: {} },
    rect: { current: { initial: null, translated: null } },
  };
  return readActiveDragSource(emptyActive);
}

/** The host the message box is on: the rows' own unless a case says not. */
let messageBoxHostId = HOST_ID;

/** Whether the rows are drawn ahead of the task's own list of chats. */
let rowsAhead = false;

async function renderHarness(): Promise<Harness> {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Builder",
      chatKind: "bot",
      hostId: HOST_ID,
      userId: OWNER_ID,
    }),
    chatProjection(THREAD_ID, {
      title: "Fix the login",
      chatKind: "thread",
      threadOf: BOT_ID,
      hostId: HOST_ID,
      userId: OWNER_ID,
    }),
  ]);
  const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (session === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(session, HOST_ID);
  mounted.editor = null;
  mounted.target = null;
  mounted.lastActiveId = null;
  mounted.unmountRow = () => undefined;
  const rootRoute = createRootRoute({ component: () => <Panel /> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => {
    expect(mounted.editor?.isReady()).toBe(true);
    expect(mounted.target).not.toBeNull();
  });
  return {
    editor: {
      get current() {
        return mounted.editor;
      },
    },
    target: {
      get current() {
        return mounted.target;
      },
    },
    controls: {
      unmountRow: (chatId) => {
        mounted.unmountRow(chatId);
      },
    },
  };
}

const queryClient = new QueryClient();

function Panel(): ReactNode {
  const [rows, setRows] = useState<ReadonlyMap<string, OpenedChatRow>>(
    () =>
      new Map([
        [BOT_ID, BOT_ROW],
        [THREAD_ID, THREAD_ROW],
      ]),
  );
  useLayoutEffect(() => {
    mounted.unmountRow = (chatId) => {
      setRows((current) => {
        const next = new Map(current);
        next.delete(chatId);
        return next;
      });
    };
  }, []);
  const bot = rows.get(BOT_ID);
  const thread = rows.get(THREAD_ID);
  const openRows = useMemo(
    (): OpenChatRows => ({ aheadOfList: rowsAhead, read: (state) => state }),
    [],
  );
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}>
        <RootDndProvider>
          <OpenChatRowsContext value={openRows}>
            {bot === undefined ? null : <Row chat={bot} rowKind="bot" />}
            {thread === undefined ? null : (
              <Row chat={thread} rowKind="thread" />
            )}
          </OpenChatRowsContext>
          <MessageBox />
          <TargetProbe />
        </RootDndProvider>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function Row(props: {
  readonly chat: OpenedChatRow;
  readonly rowKind: "bot" | "thread";
}): ReactNode {
  const powers = useChatRowPowers(props.chat.id, props.chat.hostId);
  const opens =
    props.rowKind === "bot"
      ? powers !== "set-aside" && !props.chat.pendingMove
      : powers !== "set-aside";
  const {
    setNodeRef: dragRef,
    onPointerDown,
    onTouchStart,
  } = useTaskPanelChatDrag({
    epicId: EPIC_ID,
    viewTabId: VIEW_TAB_ID,
    sessionHostId: HOST_ID,
    chat: props.chat,
    rowKind: props.rowKind,
    opens,
  });
  return (
    <button
      ref={dragRef}
      onPointerDown={onPointerDown}
      onTouchStart={onTouchStart}
      type="button"
      data-testid={`row-${props.chat.id}`}
    >
      {props.chat.title}
    </button>
  );
}

/** The message box's drop target and active drag id, as the root context holds them. */
function TargetProbe(): ReactNode {
  const { active, droppableContainers } = useDndContext();
  useEffect(() => {
    if (active !== null) {
      mounted.lastActiveId = String(active.id);
    }
    for (const container of droppableContainers.values()) {
      const target = readComposerAttachmentDropTargetData(
        container.data.current,
      );
      if (target !== null) mounted.target = target;
    }
  });
  return null;
}

function MessageBox(): ReactNode {
  const [pickerStore] = useState<ComposerPickerStore>(() =>
    createComposerPickerStore(),
  );
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  return (
    <ComposerAttachmentDropZone
      viewTabId={VIEW_TAB_ID}
      hostId={messageBoxHostId}
      chatId={null}
      mentionRoots={[]}
      editorRef={editorRef}
    >
      <div data-testid="message-box">
        <ComposerPromptEditor
          ref={(handle) => {
            editorRef.current = handle;
            mounted.editor = handle;
          }}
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
    </ComposerAttachmentDropZone>
  );
}

function messageBoxElement(): HTMLElement {
  const box = screen.getByTestId("message-box").parentElement;
  if (box === null) throw new Error("Expected the drop zone's wrapper");
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
    rect(200, 0, 400, 100),
  );
  return box;
}

/** Presses a row and moves past the activation distance. */
function startDrag(chatId: string, pointerType: "mouse" | "pen"): void {
  messageBoxElement();
  const row = screen.getByTestId(`row-${chatId}`);
  act(() => {
    fireEvent.pointerDown(row, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      pointerType,
      clientX: 10,
      clientY: 10,
    });
  });
  act(() => {
    fireEvent.pointerMove(document, { pointerId: 1, clientX: 30, clientY: 10 });
  });
}

async function moveOverMessageBox(): Promise<void> {
  act(() => {
    fireEvent.pointerMove(document, {
      pointerId: 1,
      clientX: 300,
      clientY: 20,
    });
  });
  await act(async () => {
    await Promise.resolve();
  });
}

function release(): void {
  act(() => {
    fireEvent.pointerUp(document, { pointerId: 1, clientX: 300, clientY: 20 });
  });
}

function mentionedChatIds(editor: Harness["editor"]): ReadonlyArray<unknown> {
  const nodes = editor.current?.getJSON().content?.[0]?.content ?? [];
  return nodes.flatMap((node) =>
    node.type === "mention" ? [node.attrs?.chatId] : [],
  );
}

describe("a task panel row dragged to a message box", () => {
  const DONE: ChatMigrationResult = {
    runId: 1,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
  };

  it.each([
    [
      "set aside, over its stated kind",
      { setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: BOT_ID }] },
      "bot",
      true,
    ],
    [
      "being updated, with no kind",
      { kindlessAreUpdating: true },
      undefined,
      false,
    ],
  ] as const)(
    "drags and mentions the row of a chat %s (no powers gate)",
    async (_state, result, chatKind, mentionOnly) => {
      const { editor } = await renderHarness();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      act(() => {
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [BOT_ID]: { ...state.chats.byId[BOT_ID], chatKind },
            },
          },
          chatMigration: {
            generation: "generation-1",
            seq: 1,
            result: { ...DONE, ...result },
            lastFinished: null,
          },
        }));
      });

      startDrag(BOT_ID, "mouse");
      await moveOverMessageBox();

      expect(screen.getByTestId("drag-overlay-marker").textContent).toContain(
        "Builder",
      );
      expect(keptSourceForLastActive()).toMatchObject({
        kind: SIDEBAR_NODE_DND_TYPE,
        nodeId: BOT_ID,
        chatRow: true,
        rowKind: "bot",
        title: null,
        mentionOnly,
      });
      release();
      await waitFor(() => {
        expect(mentionedChatIds(editor)).toEqual([BOT_ID]);
      });
    },
  );

  it("does not drag a row drawn ahead of the task's own list", async () => {
    rowsAhead = true;
    await renderHarness();

    startDrag(BOT_ID, "mouse");

    expect(screen.queryByTestId("drag-overlay-marker")).toBeNull();
  });

  it("mentions the row's chat, with the drag overlay up while it moves", async () => {
    const { editor } = await renderHarness();
    startDrag(BOT_ID, "mouse");
    await moveOverMessageBox();
    expect(screen.getByTestId("drag-overlay-marker").textContent).toContain(
      "Builder",
    );
    expect(screen.queryByText("Drop to attach")).not.toBeNull();
    release();
    await waitFor(() => {
      expect(mentionedChatIds(editor)).toEqual([BOT_ID]);
    });
  });

  it("uses the payload kept from drag start once the row unmounts mid-drag (archived)", async () => {
    const { editor, controls } = await renderHarness();
    startDrag(THREAD_ID, "mouse");
    expect(keptSourceForLastActive()).toMatchObject({
      kind: SIDEBAR_NODE_DND_TYPE,
      nodeId: THREAD_ID,
      publishedChatId: "thread-1-carried-on",
      chatRow: true,
      rowKind: "thread",
      title: null,
      mentionOnly: false,
    });
    act(() => {
      controls.unmountRow(THREAD_ID);
    });
    expect(screen.queryByTestId(`row-${THREAD_ID}`)).toBeNull();
    await moveOverMessageBox();
    expect(screen.queryByText("Drop to attach")).not.toBeNull();
    release();
    await waitFor(() => {
      expect(mentionedChatIds(editor)).toEqual([THREAD_ID]);
    });
    expect(keptSourceForLastActive()).toBeNull();
  });

  it("mentions a bot dropped on a message box on another host", async () => {
    messageBoxHostId = "host-2";
    const { editor } = await renderHarness();
    startDrag(BOT_ID, "mouse");
    expect(keptSourceForLastActive()).toMatchObject({
      kind: SIDEBAR_NODE_DND_TYPE,
      hostId: HOST_ID,
      nodeId: BOT_ID,
      chatRow: true,
      rowKind: "bot",
      title: null,
      mentionOnly: false,
    });

    await moveOverMessageBox();
    expect(screen.queryByText("Drop to attach")).not.toBeNull();
    release();
    await waitFor(() => {
      expect(mentionedChatIds(editor)).toEqual([BOT_ID]);
    });
  });

  it("clears the kept payload on cancel, and a second drag carries its own", async () => {
    const { editor, controls } = await renderHarness();
    startDrag(BOT_ID, "mouse");
    expect(keptSourceForLastActive()).toMatchObject({
      kind: SIDEBAR_NODE_DND_TYPE,
      nodeId: BOT_ID,
      chatRow: true,
      rowKind: "bot",
      title: null,
      mentionOnly: false,
    });
    act(() => {
      fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    });
    expect(keptSourceForLastActive()).toBeNull();
    act(() => {
      fireEvent.pointerUp(document, { pointerId: 1, clientX: 30, clientY: 10 });
    });

    startDrag(THREAD_ID, "mouse");
    expect(keptSourceForLastActive()).toMatchObject({
      kind: SIDEBAR_NODE_DND_TYPE,
      nodeId: THREAD_ID,
      chatRow: true,
      rowKind: "thread",
      title: null,
      mentionOnly: false,
    });
    act(() => {
      controls.unmountRow(THREAD_ID);
    });
    await moveOverMessageBox();
    release();
    await waitFor(() => {
      expect(mentionedChatIds(editor)).toEqual([THREAD_ID]);
    });
  });

  it("clears the kept payload when the provider unmounts mid-drag", async () => {
    await renderHarness();
    startDrag(BOT_ID, "mouse");
    expect(keptSourceForLastActive()).toMatchObject({
      kind: SIDEBAR_NODE_DND_TYPE,
      nodeId: BOT_ID,
      chatRow: true,
      rowKind: "bot",
      title: null,
      mentionOnly: false,
    });
    cleanup();
    expect(keptSourceForLastActive()).toBeNull();
  });
});

describe("a task panel row on a touch-primary device", () => {
  afterEach(() => vi.useRealTimers());

  it("starts no drag for a pen's press and move, which is the list's scroll", async () => {
    touch.pointer = true;
    await renderHarness();

    startDrag(BOT_ID, "pen");

    expect(screen.queryByTestId("drag-overlay-marker")).toBeNull();
  });

  it("drags on a mouse's press", async () => {
    touch.pointer = true;
    await renderHarness();

    startDrag(BOT_ID, "mouse");

    expect(screen.getByTestId("drag-overlay-marker").textContent).toContain(
      "Builder",
    );
    release();
  });

  it("drags once a finger has held it", async () => {
    touch.pointer = true;
    await renderHarness();
    const row = screen.getByTestId(`row-${BOT_ID}`);
    const finger = { identifier: 1, target: row, clientX: 10, clientY: 10 };
    const press = createEvent.touchStart(row);
    // jsdom builds a plain array from the init's touches, without `TouchList.item`.
    Object.defineProperty(press, "touches", {
      value: Object.assign([finger], { item: () => finger }),
    });
    vi.useFakeTimers();

    fireEvent(row, press);
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS);
    });

    expect(screen.getByTestId("drag-overlay-marker").textContent).toContain(
      "Builder",
    );
    fireEvent.touchEnd(row, { touches: [], changedTouches: [finger] });
    vi.runOnlyPendingTimers();
  });
});

describe("the message box's drop zone", () => {
  it("refuses a row from another view tab in accepts and ignores it in attach", async () => {
    const { editor, target } = await renderHarness();
    const zone = target.current;
    if (zone === null) throw new Error("Expected the message box's target");
    const fromHere: EpicCanvasSidebarNodeDragData = {
      kind: SIDEBAR_NODE_DND_TYPE,
      epicId: EPIC_ID,
      viewTabId: VIEW_TAB_ID,
      hostId: HOST_ID,
      nodeId: BOT_ID,
      ownerUserId: OWNER_ID,
      chatRow: true,
      rowKind: "bot",
      title: null,
      mentionOnly: true,
    };
    const fromAnotherTab = { ...fromHere, viewTabId: "view-2" };

    expect(zone.accepts(fromAnotherTab)).toBe(false);
    act(() => {
      zone.attach(fromAnotherTab);
    });
    expect(editor.current?.isEmpty()).toBe(true);

    expect(zone.accepts(fromHere)).toBe(true);
    act(() => {
      zone.attach(fromHere);
    });
    expect(mentionedChatIds(editor)).toEqual([BOT_ID]);
  });
});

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

const SESSION_HOST_ID = "session-host";
const UNHOSTED_ID = "unhosted-1";
const MOVING_ID = "moving-1";
const CHILD_ID = "child-1";
const PARENT_ID = "parent-1";

type NameDrag = Parameters<typeof useTaskChatNameDrag>[0];

const NAMED_BOT: NameDrag = { chatId: BOT_ID, hostId: HOST_ID, jump: null };

function DraggableName(props: NameDrag): ReactNode {
  const { setNodeRef, onPointerDown, cursorClass } = useTaskChatNameDrag(props);
  return (
    <button
      type="button"
      ref={setNodeRef}
      onPointerDown={onPointerDown}
      className={cursorClass ?? undefined}
    >
      name
    </button>
  );
}

/**
 * A name in a view tab of an open task, which holds a bot, a chat no computer
 * is recorded for, one still being moved and one whose parent is not here.
 */
function renderName(drag: NameDrag, viewTabId: string | null) {
  const chat = (id: string, overrides: Parameters<typeof chatProjection>[1]) =>
    chatProjection(id, { hostId: HOST_ID, userId: OWNER_ID, ...overrides });
  warmEpic(EPIC_ID, [
    chat(BOT_ID, {}),
    chat(UNHOSTED_ID, { hostId: null }),
    chat(MOVING_ID, { pendingMove: true }),
    chat(CHILD_ID, { parentId: PARENT_ID }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, SESSION_HOST_ID);
  const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
  render(
    <DragSurface onDrag={onDrag}>
      <EpicSessionContext value={handle}>
        <EpicViewTabContext value={viewTabId}>
          <DraggableName {...drag} />
        </EpicViewTabContext>
      </EpicSessionContext>
    </DragSurface>,
  );
  return {
    handle,
    onDrag,
    name: screen.getByRole("button", { name: "name" }),
  };
}

function carried(
  nodeId: string,
  hostId: string,
  jump: ChatNameJump | null,
): EpicCanvasSidebarNodeDragData {
  return {
    kind: SIDEBAR_NODE_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId: VIEW_TAB_ID,
    hostId,
    nodeId,
    ownerUserId: OWNER_ID,
    chatRow: true,
    mentionOnly: false,
    rowKind: null,
    title: null,
    jump: jump ?? undefined,
  };
}

describe("a chat's name as a drag source", () => {
  const AT_A_MESSAGE: ChatNameJump = { kind: "message", messageId: "m-1" };
  const AT_A_RECEIPT: ChatNameJump = { kind: "receipt", messageId: "m-2" };

  it.each([
    { click: "that only opens it", hostId: HOST_ID, jump: null },
    { click: "from a name that says no computer", hostId: null, jump: null },
    { click: "that goes to a message", hostId: HOST_ID, jump: AT_A_MESSAGE },
    { click: "that goes to a receipt", hostId: HOST_ID, jump: AT_A_RECEIPT },
  ])("carries the chat of a click $click", ({ hostId, jump }) => {
    const { onDrag, name } = renderName(
      { ...NAMED_BOT, hostId, jump },
      VIEW_TAB_ID,
    );
    expect(name.classList).toContain("cursor-grab");

    dragWithMouse(name, document.body);

    expect(onDrag.mock.calls).toEqual([[carried(BOT_ID, HOST_ID, jump)]]);
  });

  it("takes the task's computer for a chat with none recorded", () => {
    const { onDrag, name } = renderName(
      { ...NAMED_BOT, chatId: UNHOSTED_ID, hostId: null },
      VIEW_TAB_ID,
    );

    dragWithMouse(name, document.body);

    expect(onDrag.mock.calls).toEqual([
      [carried(UNHOSTED_ID, SESSION_HOST_ID, null)],
    ]);
  });

  it.each([
    {
      when: "the name stands for no chat",
      drag: { ...NAMED_BOT, chatId: null },
      viewTabId: VIEW_TAB_ID,
      coarse: false,
    },
    {
      when: "the task holds no such chat",
      drag: { ...NAMED_BOT, chatId: "someone-elses" },
      viewTabId: VIEW_TAB_ID,
      coarse: false,
    },
    {
      when: "the chat is on another computer than the name says",
      drag: { ...NAMED_BOT, hostId: "another-host" },
      viewTabId: VIEW_TAB_ID,
      coarse: false,
    },
    {
      when: "there is no view tab",
      drag: NAMED_BOT,
      viewTabId: null,
      coarse: false,
    },
    {
      when: "the pointer is touch",
      drag: NAMED_BOT,
      viewTabId: VIEW_TAB_ID,
      coarse: true,
    },
  ])(
    "offers no drag and no grab cursor when $when",
    ({ drag, viewTabId, coarse }) => {
      touch.pointer = coarse;
      const { onDrag, name } = renderName(drag, viewTabId);

      dragWithMouse(name, document.body);

      expect(onDrag).not.toHaveBeenCalled();
      expect(name.classList).not.toContain("cursor-grab");
    },
  );

  it.each([
    {
      chat: "a chat still being moved",
      chatId: MOVING_ID,
      settle: (state: OpenEpicState) => ({
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [MOVING_ID]: { ...state.chats.byId[MOVING_ID], pendingMove: false },
        },
      }),
    },
    {
      chat: "a chat whose parent has not arrived",
      chatId: CHILD_ID,
      settle: (state: OpenEpicState) => ({
        allIds: [...state.chats.allIds, PARENT_ID],
        byId: {
          ...state.chats.byId,
          [PARENT_ID]: chatProjection(PARENT_ID, { userId: OWNER_ID }),
        },
      }),
    },
  ])("drags $chat only once it would open", ({ chatId, settle }) => {
    const { handle, onDrag, name } = renderName(
      { ...NAMED_BOT, chatId },
      VIEW_TAB_ID,
    );
    dragWithMouse(name, document.body);
    expect(onDrag).not.toHaveBeenCalled();
    expect(name.classList).not.toContain("cursor-grab");

    act(() => {
      handle.store.setState((state) => ({ chats: settle(state) }));
    });
    dragWithMouse(name, document.body);

    expect(onDrag.mock.calls).toEqual([[carried(chatId, HOST_ID, null)]]);
  });
});
