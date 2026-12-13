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
  useRef,
  useState,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useDndContext } from "@dnd-kit/core";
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
  readComposerAttachmentDropTargetData,
  type ComposerAttachmentDropTargetData,
  type EpicCanvasTaskPanelChatDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { keptTaskPanelChatDragSource } from "@/components/epic-canvas/dnd/root-dnd-collision";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { TaskChatRow } from "../task-bots-model";
import { useTaskPanelChatDrag } from "../use-task-panel-chat-drag";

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
const THREAD_ROW = taskChatRow(THREAD_ID, "Fix the login", BOT_ID);

afterEach(() => {
  cleanup();
  coolAllEpics();
  messageBoxHostId = HOST_ID;
  useEpicDndStore.getState().dragEnded();
});

/** What the harness lets a test change while a drag is in flight. */
interface HarnessControls {
  readonly unmountRow: (chatId: string) => void;
  /** Gives a mounted row a new record, as a record update does. */
  readonly updateRow: (chat: TaskChatRow) => void;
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
  unmountRow: (chatId: string) => void;
  updateRow: (chat: TaskChatRow) => void;
} = {
  editor: null,
  target: null,
  unmountRow: () => undefined,
  updateRow: () => undefined,
};

/** The host the message box is on: the rows' own unless a case says not. */
let messageBoxHostId = HOST_ID;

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
  mounted.unmountRow = () => undefined;
  mounted.updateRow = () => undefined;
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
      updateRow: (chat) => {
        mounted.updateRow(chat);
      },
    },
  };
}

const queryClient = new QueryClient();

function Panel(): ReactNode {
  const [rows, setRows] = useState<ReadonlyMap<string, TaskChatRow>>(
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
    mounted.updateRow = (chat) => {
      setRows((current) => new Map(current).set(chat.id, chat));
    };
  }, []);
  const bot = rows.get(BOT_ID);
  const thread = rows.get(THREAD_ID);
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}>
        <RootDndProvider>
          {bot === undefined ? null : <Row chat={bot} rowKind="bot" />}
          {thread === undefined ? null : <Row chat={thread} rowKind="thread" />}
          <MessageBox />
          <TargetProbe />
        </RootDndProvider>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function Row(props: {
  readonly chat: TaskChatRow;
  readonly rowKind: "bot" | "thread";
}): ReactNode {
  const { setNodeRef: dragRef, onPointerDown } = useTaskPanelChatDrag({
    epicId: EPIC_ID,
    viewTabId: VIEW_TAB_ID,
    sessionHostId: HOST_ID,
    chat: props.chat,
    rowKind: props.rowKind,
    label: props.chat.title,
    pinKey: null,
  });
  return (
    <button
      ref={dragRef}
      onPointerDown={onPointerDown}
      type="button"
      data-testid={`row-${props.chat.id}`}
    >
      {props.chat.title}
    </button>
  );
}

/** The message box's drop target, as the root context holds it. */
function TargetProbe(): ReactNode {
  const { droppableContainers } = useDndContext();
  useEffect(() => {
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
function startDrag(chatId: string): void {
  messageBoxElement();
  const row = screen.getByTestId(`row-${chatId}`);
  act(() => {
    fireEvent.pointerDown(row, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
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
    exemptChatIds: [],
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
  };

  it.each([
    [
      "set aside, over its stated kind",
      { setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: BOT_ID }] },
      "bot",
    ],
    ["being updated, with no kind", { kindlessAreUpdating: true }, undefined],
  ] as const)(
    "starts no drag from the row of a chat %s, and mentions nothing",
    async (_state, result, chatKind) => {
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

      startDrag(BOT_ID);
      await moveOverMessageBox();

      expect(screen.queryByTestId("task-panel-chat-drag-overlay")).toBeNull();
      expect(keptTaskPanelChatDragSource()).toBeNull();
      release();
      await act(async () => {
        await Promise.resolve();
      });
      expect(mentionedChatIds(editor)).toEqual([]);
    },
  );

  it("adds no mention when the chat is set aside while its drag is out", async () => {
    const { editor } = await renderHarness();
    startDrag(BOT_ID);
    await moveOverMessageBox();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);

    act(() => {
      handle.store.setState({
        chatMigration: {
          generation: "generation-1",
          seq: 1,
          result: {
            ...DONE,
            setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: BOT_ID }],
          },
          lastFinished: null,
        },
      });
    });
    release();
    await act(async () => {
      await Promise.resolve();
    });

    expect(mentionedChatIds(editor)).toEqual([]);
  });

  it("mentions the row's chat, with the drag overlay up while it moves", async () => {
    const { editor } = await renderHarness();
    startDrag(BOT_ID);
    await moveOverMessageBox();
    expect(
      screen.getByTestId("task-panel-chat-drag-overlay").textContent,
    ).toContain("Builder");
    expect(screen.queryByText("Drop to attach")).not.toBeNull();
    release();
    await waitFor(() => {
      expect(mentionedChatIds(editor)).toEqual([BOT_ID]);
    });
  });

  it("uses the payload kept from drag start once the row unmounts mid-drag (archived)", async () => {
    const { editor, controls } = await renderHarness();
    startDrag(THREAD_ID);
    expect(keptTaskPanelChatDragSource()).toMatchObject({ chatId: THREAD_ID });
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
    expect(keptTaskPanelChatDragSource()).toBeNull();
  });

  it("judges the drop by the identity captured at drag start, though the mounted row moves to another host mid-drag", async () => {
    // A message box on the host the chat moves to, which the row named at
    // drag start would not match.
    messageBoxHostId = "host-2";
    const { editor, controls } = await renderHarness();
    startDrag(BOT_ID);
    expect(keptTaskPanelChatDragSource()).toMatchObject({ hostId: HOST_ID });

    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [BOT_ID]: { ...state.chats.byId[BOT_ID], hostId: "host-2" },
          },
        },
      }));
      controls.updateRow({ ...BOT_ROW, hostId: "host-2" });
    });
    // Still the same mounted row, now naming the new host.
    expect(screen.getByTestId(`row-${BOT_ID}`)).toBeTruthy();

    await moveOverMessageBox();
    expect(screen.queryByText("Drop to attach")).toBeNull();
    release();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mentionedChatIds(editor)).toEqual([]);
  });

  it("clears the kept payload on cancel, and a second drag carries its own", async () => {
    const { editor, controls } = await renderHarness();
    startDrag(BOT_ID);
    expect(keptTaskPanelChatDragSource()).toMatchObject({ chatId: BOT_ID });
    act(() => {
      fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    });
    expect(keptTaskPanelChatDragSource()).toBeNull();
    act(() => {
      fireEvent.pointerUp(document, { pointerId: 1, clientX: 30, clientY: 10 });
    });

    startDrag(THREAD_ID);
    expect(keptTaskPanelChatDragSource()).toMatchObject({ chatId: THREAD_ID });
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
    startDrag(BOT_ID);
    expect(keptTaskPanelChatDragSource()).toMatchObject({ chatId: BOT_ID });
    cleanup();
    expect(keptTaskPanelChatDragSource()).toBeNull();
  });
});

describe("the message box's drop zone", () => {
  it("refuses a row from another view tab in accepts and ignores it in attach", async () => {
    const { editor, target } = await renderHarness();
    const zone = target.current;
    if (zone === null) throw new Error("Expected the message box's target");
    const fromHere: EpicCanvasTaskPanelChatDragData = {
      kind: "task-panel-chat",
      epicId: EPIC_ID,
      viewTabId: VIEW_TAB_ID,
      chatId: BOT_ID,
      ownerUserId: OWNER_ID,
      hostId: HOST_ID,
      occurrenceId: "row",
      rowKind: "bot",
      label: "Builder",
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
