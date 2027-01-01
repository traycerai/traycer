import {
  activateFixtureTile,
  placeFixtureTile,
  postedJumpForChat,
} from "@/__tests__/posted-transcript-jump";
import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { Mock, MockInstance } from "vitest";
import { useState, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  AGENT_CONTENT,
  agentMessage,
  deliveryUserActions,
  editingUserActions,
  INLINE_EDIT_INITIAL_CONTENT,
  NO_BACKGROUND_TOOL_BLOCK_IDS,
  plainUserMessage,
  render,
  SENT_AT,
  sendingBar,
  stubResizeObserver,
  TAB_HOST_ID,
  visibleStatusTexts,
} from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import {
  Conversation,
  Stamped,
} from "@/components/chat/__tests__/chat-message-user-body-fixture-components";
import {
  deriveA2AReceivedCollapsibleKey,
  deriveInterviewCollapsibleKey,
} from "@/components/chat/chat-collapsible-key";
import { chatFindMessageContentUnitId } from "@/components/chat/chat-find";
import {
  ForceOpenHandle,
  type ForceOpen,
} from "@/components/chat/__tests__/chat-find-drawn-units";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { ChatSendOffReasonContext } from "@/components/chat/chat-send-off-reason-context";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  useComposerDropScope,
  useComposerDropScopeTarget,
} from "@/components/chat/composer/composer-drop-scope";
import { CHAT_TIMELINE_SCROLLER_MOVED_EVENT } from "@/components/chat/chat-timeline-follow-latch";
import type { SetupWorkspaceState } from "@traycer/protocol/persistence/chat-transcript/setup-card-windows";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createStore } from "zustand/vanilla";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
} from "@/components/courier/courier-time-label";
import type { TabActivationIntent } from "@/lib/tab-navigation/intents";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  buildComposerClipboardHtml,
  composerClipboardPlainText,
  parseComposerClipboardHtml,
} from "@/lib/composer/composer-clipboard";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  ChatMessage,
  type ChatMessageDeliveryPhase,
  type ChatMessageUserActions,
} from "@/components/chat/chat-message";
import { deliveringUserMessageActionsFor } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import {
  transcriptShowsSetupCard,
  transcriptShowsWorkingRow,
} from "@/stores/chats/rendered-messages";
import { useSetA2AReceivedOpen } from "@/stores/chats/a2a-open-store-context";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import {
  useChatCollapsibleTileInstanceId,
  useSetChatFindForcedOpen,
} from "@/stores/chats/chat-find-force-store-context";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { getImageBytes } from "@/lib/composer/landing-image-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { resetLandingImageBudgetReservationsForTesting } from "@/lib/composer/landing-image-budget";
import { formatFullTimestamp, formatMessageTime } from "@/lib/relative-time";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  acceptedLocalSend,
  unacceptedLocalSend,
} from "@/stores/chats/__tests__/unaccepted-local-send";
import { PaneFocusProbeContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  focusRegisteredActiveComposer,
  registerComposerFocus,
} from "@/lib/composer/composer-focus-registry";
import type { ComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import { CHAT_ATTACHMENT_READ_TIMEOUT_MS } from "@/lib/attachments/use-chat-image-fetcher";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

// The inline edit composer now runs `reingestPendingImages` on mount and
// a real file paste through `LandingImageWrite.put` - both write to the window's image
// partition (IndexedDB), which this environment has none of by default.
// Every test in this file that touches the edit composer needs one, the same
// way the landing paste suites already do. The budget reservation ledger is
// ALSO a module-level singleton with no per-test reset of its own - without
// clearing it, an outstanding reservation from an earlier image-paste test in
// this file can make a later paste's `reserveLandingImageBudget` refuse and
// leave that test's ingest stuck pending.
beforeEach(() => {
  // jsdom has no ResizeObserver, which the strip beside a bubble measures with.
  stubResizeObserver();
  installFreshIndexedDb();
  resetLandingImageBudgetReservationsForTesting();
  localHost.id = null;
  fileDropMocks.resolveDroppedFilePaths.mockReset();
  fileDropMocks.resolveDroppedFilePaths.mockResolvedValue([]);
});

const attachmentMocks = vi.hoisted(() => {
  const fetch = vi.fn((_hash: string, _signal: AbortSignal) =>
    Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), mediaType: null }),
  );
  return {
    fetch,
    // Built ONCE, not per call. These stand in for hooks that memoize, and
    // the blob-url effect takes the fetcher as a dependency - a factory
    // returning a fresh object each render re-runs that effect forever.
    epicFetcher: { scopeKey: "test-epic-scope", fetch },
    chatFetcher: { scopeKey: "test-chat-scope", fetch },
    readChatBytes: vi.fn(
      (_hash: string): Promise<Uint8Array<ArrayBuffer> | null> =>
        Promise.resolve(new Uint8Array([1, 2, 3])),
    ),
  };
});
const composerPickerMocks = vi.hoisted(() => ({
  useComposerPickerItems: vi.fn(
    (_input: { readonly pickerStore: ComposerPickerStore }) => undefined,
  ),
}));
const reportableErrorToastMock = vi.hoisted(() => vi.fn());
const fileDropMocks = vi.hoisted(() => ({
  resolveDroppedFilePaths:
    vi.fn<(files: ReadonlyArray<File>) => Promise<string[]>>(),
}));
/** This renderer's own host id: `null` is the real answer with no host runtime. */
const localHost = vi.hoisted(() => ({ id: null as string | null }));
const openEpicHandleMocks = vi.hoisted(() => ({
  /** A real open task's session, which wins over `handle` while set. */
  warm: null as OpenEpicStoreHandle | null,
  handle: null as {
    store: {
      getState: () => {
        chats: { byId: Record<string, never>; allIds: string[] };
      };
    };
  } | null,
}));

// A bubble's actions are drawn when the page is idle, which it is here at once.
vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    run();
    return () => undefined;
  },
}));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: reportableErrorToastMock,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: fileDropMocks.resolveDroppedFilePaths,
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => localHost.id,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () =>
    openEpicHandleMocks.warm ?? openEpicHandleMocks.handle,
  useOpenEpicHandle: () => {
    const handle = openEpicHandleMocks.warm ?? openEpicHandleMocks.handle;
    if (handle === null) {
      throw new Error("useOpenEpicHandle requires a handle in this test");
    }
    return handle;
  },
}));

// Cross-task opens go through the top-level task navigation seam
// (`activateTabIntent`), not the current task's tile navigation.
const navigationMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  activateTabIntent:
    vi.fn<
      (
        navigate: unknown,
        intent: TabActivationIntent,
        extra: unknown,
      ) => boolean
    >(),
  navigateToTabIntent:
    vi.fn<(navigate: unknown, intent: unknown, options: unknown) => void>(),
}));

vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({ hostIds: [], resolved: false }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useNavigate: () => navigationMocks.navigate };
});

vi.mock("@/lib/tab-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tab-navigation")>();
  return {
    ...actual,
    activateTabIntent: navigationMocks.activateTabIntent,
    navigateToTabIntent: navigationMocks.navigateToTabIntent,
  };
});

function expectCrossTaskActivation(node: {
  readonly id: string;
  readonly type: "chat";
  readonly hostId: string;
}): void {
  expect(navigationMocks.activateTabIntent).toHaveBeenCalledTimes(1);
  const call = navigationMocks.activateTabIntent.mock.calls.at(0);
  if (call === undefined) throw new Error("activateTabIntent was not called");
  const [navigate, intent] = call;
  expect(navigate).toBe(navigationMocks.navigate);
  expect(intent).toMatchObject({
    kind: "open-epic",
    epicId: "epic-2",
    includeNestedFocus: true,
    preparation: { kind: "open-tile", gesture: "explicit", node },
  });
  // No double open through the current task's tile navigation.
  expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
}

vi.mock("@/hooks/host/use-host-query", async () => {
  const { stubHostQueryResult } =
    await import("@/lib/host/test-support/stub-host-query-result");
  return { useHostQuery: () => stubHostQueryResult(undefined) };
});

// The same-task peer's title, which a case may set to a reserved one.
const selectorMocks = vi.hoisted(() => ({ localTitle: "Review Agent" }));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  // Read from the open task's session, as a name's drag reads its chat.
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicAgentReference: (artifactId: string | null) => {
    if (artifactId === "agent-sender-1") {
      return {
        id: "agent-sender-1",
        parentId: null,
        title: selectorMocks.localTitle,
        hostId: "host-1",
      };
    }
    return null;
  },
  useMaybeOpenEpicId: () => "epic-1",
}));

const tileNavigationMocks = vi.hoisted(() => ({
  openTile: vi.fn<(...args: readonly unknown[]) => null>(() => null),
}));

// Cross-task senders come from the shared `useA2AMessagePeer` hook. An id with
// no entry falls through to the real hook so same-task tests are unchanged.
const peerMocks = vi.hoisted(() => ({
  /** Every (agentId, origin) the card asked the hook about. */
  origins: [] as { agentId: string; origin: unknown }[],
  byId: {} as Record<
    string,
    {
      epicId: string;
      agentId: string;
      hostId: string;
      title: string | null;
      surface: "gui" | "tui";
      bot: { botId: string; title: string } | null;
    } | null
  >,
}));

vi.mock(
  import("@/hooks/agent/use-a2a-message-peer"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      useA2AMessagePeer: (
        agentId: string,
        origin: Parameters<typeof actual.useA2AMessagePeer>[1],
      ) => {
        peerMocks.origins.push({ agentId, origin });
        return agentId in peerMocks.byId
          ? peerMocks.byId[agentId]
          : actual.useA2AMessagePeer(agentId, origin);
      },
    };
  },
);

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: tileNavigationMocks.openTile,
    openTileReportingPlacement: (
      intent: Parameters<typeof placeFixtureTile>[0],
      provenance: string,
    ) => {
      tileNavigationMocks.openTile(intent, provenance);
      return placeFixtureTile(intent);
    },
  }),
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
  useMaybeTabHostClient: () => null,
}));

vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: composerPickerMocks.useComposerPickerItems,
}));

vi.mock(
  import("@/lib/attachments/use-attachment-blob-src"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      useEpicImageFetcher: () => attachmentMocks.epicFetcher,
    };
  },
);

vi.mock(
  import("@/lib/attachments/use-chat-image-fetcher"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      useChatImageFetcher: () => attachmentMocks.chatFetcher,
      useChatAttachmentByteReader: () => attachmentMocks.readChatBytes,
    };
  },
);

interface OpenReceivedA2AButtonProps {
  readonly label: string;
  readonly messageId: string;
}

function OpenReceivedA2AButton(props: OpenReceivedA2AButtonProps) {
  const setOpen = useSetA2AReceivedOpen();
  return (
    <button type="button" onClick={() => setOpen(props.messageId, true)}>
      {props.label}
    </button>
  );
}

interface ForceReceivedA2AButtonProps {
  readonly label: string;
  readonly messageId: string;
}

function ForceReceivedA2AButton(props: ForceReceivedA2AButtonProps) {
  const tileInstanceId = useChatCollapsibleTileInstanceId();
  const setFindForcedOpen = useSetChatFindForcedOpen();
  const key = deriveA2AReceivedCollapsibleKey(tileInstanceId, props.messageId);
  return (
    <button type="button" onClick={() => setFindForcedOpen(key, true)}>
      {props.label}
    </button>
  );
}

const STRUCTURED_USER_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "slashCommand", attrs: { commandName: "implement" } },
        { type: "text", text: " preserve " },
        {
          type: "mention",
          attrs: {
            contextType: "file",
            path: "src/app.tsx",
            relPath: "src/app.tsx",
            pathKind: "file",
          },
        },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "bullet one" }],
            },
          ],
        },
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "bullet two" }],
            },
          ],
        },
      ],
    },
  ],
};

const STRUCTURED_IMAGE_USER_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "slashCommand", attrs: { commandName: "plan" } },
        { type: "text", text: " can you see this " },
        imageNode("img-1", "first.png"),
        { type: "text", text: " and this " },
        imageNode("img-2", "second.png"),
      ],
    },
  ],
};

const STRUCTURED_SKILL_TRIGGER_USER_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "slashCommand",
          attrs: { commandName: "traycer-implement", trigger: "$" },
        },
        { type: "text", text: " Implement the runtime ticket." },
      ],
    },
  ],
};

/** Visible chip text. The aria-hidden clipboard twin repeats it for copy. */
const VISIBLE_CHIP_TEXT = {
  ignore: "script, style, title, [data-composer-chip-twin]",
} as const;

describe("<UserMessageBody /> agent messages", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    attachmentMocks.fetch.mockReset();
    attachmentMocks.fetch.mockImplementation((_hash, _signal) =>
      Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), mediaType: null }),
    );
    attachmentMocks.readChatBytes.mockReset();
    attachmentMocks.readChatBytes.mockImplementation((_hash) =>
      Promise.resolve(new Uint8Array([1, 2, 3])),
    );

    composerPickerMocks.useComposerPickerItems.mockClear();
    useWorkspaceFoldersStore.setState({ byHost: {} });
    tileNavigationMocks.openTile.mockClear();
    useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  });

  it("reveals the action chip for keyboard focus", () => {
    render(
      <UserMessageBody
        actions={null}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    const actionChip = screen.getByLabelText("Copy message").parentElement;
    // The group-scoped focus reveal is fine-pointer-only (the coarse-pointer
    // "…" menu trigger lives inside the same group and must not summon the
    // chip when Radix restores focus to it); the chip's own focus-within
    // reveal stays unscoped for hardware-keyboard access on any device.
    expect(actionChip?.className).toContain(
      "pointer-fine:group-focus-within/user-message:opacity-100",
    );
    expect(actionChip?.className).toContain("focus-within:opacity-100");
  });

  it("mounts the touch actions menu trigger gated to coarse pointers", () => {
    render(
      <UserMessageBody
        actions={displayUserActions({
          onEdit: () => undefined,
          onDeleteRequest: () => undefined,
        })}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Message actions" });
    // Rest state wears the same bg-muted surface as the ghost open state, so
    // the trigger reads as a button before it is tapped.
    expect(trigger.className).toContain("bg-muted");
    const wrapper = trigger.parentElement;
    expect(wrapper?.className).toContain("hidden");
    expect(wrapper?.className).toContain("pointer-coarse:flex");
    // Resting state: the menu itself mounts nothing until opened.
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("routes touch menu Edit and Delete to the chip's own handlers", () => {
    const onEdit = vi.fn();
    const onDeleteRequest = vi.fn();
    render(
      <UserMessageBody
        actions={displayUserActions({ onEdit, onDeleteRequest })}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );

    screen.getByRole("menuitem", { name: "Copy" });
    const deleteItem = screen.getByRole("menuitem", { name: "Delete" });
    expect(deleteItem.getAttribute("data-variant")).toBe("destructive");
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Edit" }), {
      key: "Enter",
    });
    expect(onEdit).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Delete" }), {
      key: "Enter",
    });
    expect(onDeleteRequest).toHaveBeenCalledTimes(1);
  });

  it("keeps only Copy in the touch menu while message actions are gated off", () => {
    render(
      <UserMessageBody
        actions={null}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );

    screen.getByRole("menuitem", { name: "Copy" });
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("keeps only Copy in the touch menu while the row's delivery is unresolved", () => {
    render(
      <UserMessageBody
        actions={deliveryUserActions("pending")}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );
    screen.getByRole("menuitem", { name: "Copy" });
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("returns Edit and Delete to the touch menu once the row has started", () => {
    render(
      <UserMessageBody
        actions={displayUserActions({
          onEdit: () => undefined,
          onDeleteRequest: () => undefined,
        })}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );
    screen.getByRole("menuitem", { name: "Copy" });
    screen.getByRole("menuitem", { name: "Edit" });
    screen.getByRole("menuitem", { name: "Delete" });
  });

  it("offers no Delete, in the chip or the touch menu, on a message that cannot be deleted from, and keeps Edit and Copy", () => {
    render(
      <UserMessageBody
        actions={displayUserActions({
          onEdit: () => undefined,
          onDeleteRequest: null,
        })}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    screen.getByRole("button", { name: "Edit message" });
    expect(screen.queryByRole("button", { name: "Delete message" })).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );
    screen.getByRole("menuitem", { name: "Edit" });
    screen.getByRole("menuitem", { name: "Copy" });
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("draws no touch menu when there is no Edit, no Delete and nothing to copy", () => {
    render(
      <UserMessageBody
        actions={displayUserActions({ onEdit: null, onDeleteRequest: null })}
        message={{ ...plainUserMessage(""), structuredContent: null }}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Message actions" }),
    ).toBeNull();
  });

  it("opens the touch menu on Delete alone, with no separator before it", () => {
    render(
      <UserMessageBody
        actions={displayUserActions({
          onEdit: null,
          onDeleteRequest: () => undefined,
        })}
        message={{ ...plainUserMessage(""), structuredContent: null }}
      />,
    );

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );
    screen.getByRole("menuitem", { name: "Delete" });
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("hands the corner to the delete confirm chip while it is open", () => {
    render(
      <UserMessageBody
        actions={{
          ...displayUserActions({
            onEdit: () => undefined,
            onDeleteRequest: () => undefined,
          }),
          confirmingDelete: true,
        }}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Message actions" }),
    ).toBeNull();
    screen.getByRole("button", { name: "Confirm delete" });
    screen.getByRole("button", { name: "Cancel delete" });
  });

  it("copies the same rich clipboard payload from the touch menu Copy item", async () => {
    const clipboard = installRichClipboardMock();
    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("merged fallback"),
              structuredContent: STRUCTURED_USER_CONTENT,
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Message actions" }),
        { button: 0 },
      );
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), {
        key: "Enter",
      });

      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      const html = await payload["text/html"].text();
      expect(parseComposerClipboardHtml(html)).toEqual(STRUCTURED_USER_CONTENT);
      expect(clipboard.writeText).not.toHaveBeenCalled();
    } finally {
      clipboard.restore();
    }
  });

  it("toggles a Show more affordance only when the prompt overflows", () => {
    withOverflowingContent(() => {
      render(
        <UserMessageBody
          actions={null}
          message={plainUserMessage("A very tall prompt.")}
        />,
      );

      const toggle = screen.getByRole("button", { name: "Show more" });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");

      fireEvent.click(toggle);

      const collapse = screen.getByRole("button", { name: "Show less" });
      expect(collapse.getAttribute("aria-expanded")).toBe("true");
    });
  });

  it("updates Show more when the same message changes text before a resize notification", () => {
    const prompt = (content: string) => (
      <UserMessageBody
        actions={null}
        message={{ ...plainUserMessage(content), structuredContent: null }}
      />
    );
    const { rerender } = render(prompt("Short"));
    withOverflowingContent(() => {
      rerender(prompt("A much longer replacement."));
      screen.getByRole("button", { name: "Show more" });
    });

    rerender(prompt("Short again"));
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("opens a folded prompt for a find match, until Show less closes it", () => {
    const message = plainUserMessage("A very tall prompt.");
    let forceOpen: ForceOpen | null = null;
    const force = (open: boolean): void => {
      act(() => {
        if (forceOpen === null) throw new Error("the prompt was not drawn");
        forceOpen(
          deriveInterviewCollapsibleKey(
            "user-body-test-tile",
            chatFindMessageContentUnitId(message.id),
          ),
          open,
        );
      });
    };
    const isOpen = (): boolean =>
      screen.queryByRole("button", { name: "Show less" }) !== null;

    withOverflowingContent(() => {
      render(
        <ChatExpansionTestProviders tileInstanceId="user-body-test-tile">
          <ForceOpenHandle
            onReady={(next) => {
              forceOpen = next;
            }}
          />
          <TabHostProvider hostId={TAB_HOST_ID}>
            <TooltipProvider>
              <UserMessageBody actions={null} message={message} />
            </TooltipProvider>
          </TabHostProvider>
        </ChatExpansionTestProviders>,
      );
      force(true);
      expect(isOpen()).toBe(true);
      // Closing it under a match lets go of the match, so it stays closed.
      fireEvent.click(screen.getByRole("button", { name: "Show less" }));
      expect(isOpen()).toBe(false);

      force(true);
      force(false);
      expect(isOpen()).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Show less" }));
      expect(isOpen()).toBe(false);
    });
  });

  it("omits the Show more affordance for short prompts", () => {
    const { container } = render(
      <UserMessageBody
        actions={null}
        message={plainUserMessage("A short prompt.")}
      />,
    );

    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(container.querySelector("[data-quotable]")).toBeNull();
  });

  it("renders an image attachment as a numbered tile", () => {
    const { container } = render(
      <UserMessageBody
        actions={null}
        message={{
          ...plainUserMessage("Inspect this screenshot."),
          attachments: [
            {
              kind: "image",
              hash: null,
              mediaType: "image/png",
              dataUrl: "data:image/png;base64,aW1hZ2U=",
              name: "screenshot.png",
              size: 128,
            },
          ],
        }}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Open Image#1: screenshot.png" }),
    ).toBeDefined();
    expect(
      container.querySelector('[data-attachment-image-badge="1"]'),
    ).not.toBeNull();
  });

  it("renders submitted image references inline with matching thumbnail order", () => {
    render(
      <UserMessageBody
        actions={null}
        message={{
          ...plainUserMessage("fallback text"),
          structuredContent: STRUCTURED_IMAGE_USER_CONTENT,
          attachments: [
            imageAttachment("first.png"),
            imageAttachment("second.png"),
          ],
        }}
      />,
    );

    // No `trigger` on the node, so the chip falls back to the canonical `/`.
    // The clipboard twin repeats that text for copy and is skipped here.
    expect(screen.getByText("/plan", VISIBLE_CHIP_TEXT)).not.toBeNull();
    expect(screen.getByText("Image#1", VISIBLE_CHIP_TEXT)).not.toBeNull();
    expect(screen.getByText("Image#2", VISIBLE_CHIP_TEXT)).not.toBeNull();
    expect(screen.getByLabelText("Attached Image#1: first.png")).not.toBeNull();
    expect(
      screen.getByLabelText("Attached Image#2: second.png"),
    ).not.toBeNull();
    expect(screen.getByLabelText("Open Image#1: first.png")).not.toBeNull();
    expect(screen.getByLabelText("Open Image#2: second.png")).not.toBeNull();
    const display = screen
      .getByLabelText("Attached Image#2: second.png")
      .closest("[data-user-message-display]");
    // No hardcoded cap of its own: it inherits the ancestor row's reading
    // width, exactly like its sibling `InlineUserMessageEditor` (which is
    // plain `w-full`) - a regression guard against either the old fixed
    // 48rem cap or the even older 85% one reappearing.
    expect(display?.className).toContain("w-full");
    expect(display?.className).not.toContain("max-w-[min(100%,48rem)]");
    expect(display?.className).not.toContain("max-w-[85%]");
  });

  // The sent message is the only place the user sees the chip after submitting,
  // so it reads back as what was written - matching the live composer's node
  // view. The node still serializes to `/name` for the host either way.
  it("renders a $-triggered chip as $name in a sent message", () => {
    render(
      <UserMessageBody
        actions={null}
        message={{
          ...plainUserMessage("fallback text"),
          structuredContent: STRUCTURED_SKILL_TRIGGER_USER_CONTENT,
        }}
      />,
    );

    expect(
      screen.getByText("$traycer-implement", VISIBLE_CHIP_TEXT),
    ).not.toBeNull();
    // The chip reads `$name`. Its clipboard twin, hidden from find and from
    // this query, carries the canonical `/name` a paste parses back.
    expect(
      screen.queryByText("/traycer-implement", VISIBLE_CHIP_TEXT),
    ).toBeNull();
    expect(
      document.querySelector("[data-composer-chip-twin]")?.textContent,
    ).toBe("/traycer-implement");
  });

  it("keeps image reference labels coherent when a user message enters edit mode", async () => {
    const message = {
      ...plainUserMessage("fallback text"),
      structuredContent: STRUCTURED_IMAGE_USER_CONTENT,
      attachments: [
        imageAttachment("first.png"),
        imageAttachment("second.png"),
      ],
    };
    const actions = editingUserActions(STRUCTURED_IMAGE_USER_CONTENT);
    const view = render(<UserMessageBody actions={null} message={message} />);

    expect(screen.getByLabelText("Attached Image#1: first.png")).not.toBeNull();

    view.rerender(
      <ChatExpansionTestProviders tileInstanceId="user-body-test-tile">
        <TabHostProvider hostId={TAB_HOST_ID}>
          <TooltipProvider>
            <UserMessageBody actions={actions} message={message} />
          </TooltipProvider>
        </TabHostProvider>
      </ChatExpansionTestProviders>,
    );

    await screen.findByLabelText("Attached Image#1: first.png");
    expect(
      screen.getByLabelText("Attached Image#2: second.png"),
    ).not.toBeNull();
    expect(screen.getByLabelText("Open Image#1: first.png")).not.toBeNull();
    expect(screen.getByLabelText("Open Image#2: second.png")).not.toBeNull();
  });

  it("uses inherited workspace roots for the inline edit skill picker", async () => {
    useWorkspaceFoldersStore.setState({
      byHost: {
        [TAB_HOST_ID]: {
          folders: ["/workspace/project"],
          folderInfoByPath: {},
          primaryPath: null,
        },
      },
    });
    render(
      <TooltipProvider>
        <UserMessageBody
          actions={editingUserActions(INLINE_EDIT_INITIAL_CONTENT)}
          message={{
            ...plainUserMessage("Edit this message"),
            structuredContent: INLINE_EDIT_INITIAL_CONTENT,
          }}
        />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(composerPickerMocks.useComposerPickerItems).toHaveBeenCalledWith(
        expect.objectContaining({
          harnessId: "claude",
          mentionRoots: ["/workspace/project"],
          agentSkills: {
            epicId: "epic-1",
            chat: { kind: "existing", chatId: "chat-1" },
          },
          isActive: true,
        }),
      );
    });
  });

  it("keeps a file dropped on the edit card out of the message box of the pane around it", () => {
    const received = vi.fn();
    function PaneBox() {
      useComposerDropScopeTarget({
        onDragEnter: received,
        onDragLeave: received,
        onDragOver: received,
        onDrop: received,
        overlayVariant: null,
      });
      return null;
    }
    function Pane() {
      const scope = useComposerDropScope();
      return (
        <div {...scope.zoneProps}>
          <UserMessageBody
            actions={editingUserActions(INLINE_EDIT_INITIAL_CONTENT)}
            message={{
              ...plainUserMessage("Edit this message"),
              structuredContent: INLINE_EDIT_INITIAL_CONTENT,
            }}
          />
          {scope.provide(<PaneBox />)}
          {scope.overlay}
        </div>
      );
    }
    render(
      <TooltipProvider>
        <Pane />
      </TooltipProvider>,
    );
    const send = screen.getByRole("button", { name: "Send edit" });
    const file = new File(["x"], "notes.txt", { type: "text/plain" });
    const transfer = {
      files: [file],
      types: ["Files"],
      items: [{ kind: "file", type: file.type, getAsFile: () => file }],
      getData: () => "",
    };

    expect(fireEvent.dragEnter(send, { dataTransfer: transfer })).toBe(true);
    expect(fireEvent.drop(send, { dataTransfer: transfer })).toBe(false);
    expect(received).not.toHaveBeenCalled();
  });

  it("ignores populated workspace roots for the inline edit skill picker when global fallback is disabled", async () => {
    useWorkspaceFoldersStore.setState({
      byHost: {
        [TAB_HOST_ID]: {
          folders: ["/workspace/project"],
          folderInfoByPath: {},
          primaryPath: null,
        },
      },
    });
    const actions = editingUserActions(INLINE_EDIT_INITIAL_CONTENT);
    const baseEditing = actions.editing;
    if (baseEditing === null) throw new Error("expected editing actions");
    render(
      <TooltipProvider>
        <UserMessageBody
          actions={{
            ...actions,
            editing: { ...baseEditing, fallbackToGlobalMentionRoots: false },
          }}
          message={{
            ...plainUserMessage("Edit this message"),
            structuredContent: INLINE_EDIT_INITIAL_CONTENT,
          }}
        />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(composerPickerMocks.useComposerPickerItems).toHaveBeenCalledWith(
        expect.objectContaining({
          harnessId: "claude",
          mentionRoots: [],
          isActive: true,
        }),
      );
    });
  });

  it("reveals an edited row that overflows its scroller with an absolute scroll target", async () => {
    // The page's frames are driven by the test: mount focus restoration and
    // the reveal's visibility check both run when the test drains them.
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const rafSpy = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((callback) => {
        const id = nextFrameId;
        nextFrameId += 1;
        frames.set(id, callback);
        return id;
      });
    const cancelSpy = vi
      .spyOn(globalThis, "cancelAnimationFrame")
      .mockImplementation((id) => {
        frames.delete(id);
      });
    const drainFrames = (): void => {
      while (frames.size > 0) {
        for (const [id, callback] of [...frames]) {
          if (!frames.has(id)) continue;
          frames.delete(id);
          callback(0);
        }
      }
    };
    let rectSpy: MockInstance<Element["getBoundingClientRect"]> | null = null;
    try {
      render(
        <div data-testid="scroller" style={{ overflowY: "auto" }}>
          <InlineEditAttachmentHarness onSubmit={vi.fn()} />
        </div>,
      );
      const scroller = screen.getByTestId("scroller");
      const scrollTo = vi.fn();
      scroller.scrollTo = scrollTo;
      const moves: unknown[] = [];
      // The edited row sits inside the viewport until the reveal is asked
      // for, so only the focus restores write the scroller before it.
      let rowBottomPx = 480;
      rectSpy = vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: Element) {
          const bottom = this === scroller ? 500 : rowBottomPx;
          const height = this === scroller ? 100 : 60;
          return {
            x: 0,
            y: bottom - height,
            width: 400,
            height,
            top: bottom - height,
            right: 400,
            bottom,
            left: 0,
            toJSON: () => ({}),
          };
        });
      scroller.addEventListener(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, (event) => {
        if (event instanceof CustomEvent) moves.push(event.detail);
      });
      const editor = await screen.findByRole("textbox", {
        name: "Edit message",
      });
      // Older rows loaded above the editor after its first focus. Each
      // remaining attempt must preserve the list's adjusted offset.
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        writable: true,
        value: 300,
      });
      drainFrames();
      expect(scroller.scrollTop).toBe(300);
      // Each restore is the app's write to the transcript's scroller, and is
      // announced as the list announces its own.
      expect(moves).not.toHaveLength(0);
      moves.length = 0;
      // A real scroller lands on the offset it is asked for, so the announced
      // move's end is the write's own target.
      scrollTo.mockImplementation((options: ScrollToOptions) => {
        if (options.top !== undefined) scroller.scrollTop = options.top;
      });
      // The scroller's viewport ends at 500; the edited row will end 120px
      // below it. iOS WebKit lands a relative `scrollBy` twice, so the reveal
      // must write the absolute target: the current offset plus the overflow
      // and padding.
      rowBottomPx = 620;
      fireEvent.paste(editor, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? " more" : ""),
        },
      });
      await waitFor(() => {
        drainFrames();
        expect(scrollTo).toHaveBeenCalledWith({ top: 436, behavior: "auto" });
      });
      // The fixture lays out no scroll range, so the target clamps to it. The
      // reveal writes the offset, so it announces `cause: "offset"`.
      expect(moves).toEqual([
        {
          from: 300,
          fromEnd: 0,
          to: 436,
          intended: 0,
          cause: "offset",
          source: "app",
        },
      ]);
      expect(scrollTo).not.toHaveBeenCalledWith(
        expect.objectContaining({ top: 620 - 500 + 16 }),
      );
    } finally {
      try {
        cleanup();
      } finally {
        frames.clear();
        rectSpy?.mockRestore();
        cancelSpy.mockRestore();
        rafSpy.mockRestore();
      }
    }
  });

  // A pasted image file is stored by content hash, so the submitted node is
  // hash-only with its bytes in the local store, never inline base64.
  it("adds multiple pasted images to the edit strip and submits hash-only nodes", async () => {
    const onSubmit = vi.fn<(content: JsonContent) => void>();
    render(<InlineEditAttachmentHarness onSubmit={onSubmit} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    const first = imageFile("first-paste.png", [1, 2, 3]);
    const second = imageFile("second-paste.png", [4, 5, 6]);

    fireEvent.paste(editor, {
      clipboardData: clipboardWithFiles([first, second]),
    });

    expect(
      await screen.findByRole("button", {
        name: "Open Image#1: first-paste.png",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Open Image#2: second-paste.png",
      }),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Image#2: second-paste.png",
      }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", {
          name: "Open Image#2: second-paste.png",
        }),
      ).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "Send edit" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitted = onSubmit.mock.calls[0][0];
    const images = collectImageAtoms(submitted);
    expect(images.map((image) => image.fileName)).toEqual(["first-paste.png"]);
    expect(images.every((image) => image.hash !== null)).toBe(true);
    expect(images.every((image) => image.b64content === null)).toBe(true);
    // The bytes are actually IN the store under that hash, not just a node
    // shaped like one.
    const hash = images[0]?.hash;
    expect(hash).not.toBeNull();
    if (hash === null) return;
    expect(Array.from((await getImageBytes(hash)) ?? [])).toEqual([1, 2, 3]);
  });

  // Format fallback: a declared MIME type outside the host's storable set
  // (PNG/JPEG/GIF/WebP/SVG) is never hashed - it takes the inline path for that
  // file alone, and still arrives as `b64content` with a null `hash`.
  //
  // The MECHANISM under that contract changed and this test moved with it:
  // every paste now reads `file.arrayBuffer()`, and the inline-vs-hash verdict
  // is made AFTER the read by `prepareComposerImageBytesOrRefuse` - a format it
  // cannot model (BMP is named in its own docblock) lands in the catch and is
  // the only producer of `byHashEligible: false`. `FileReader.readAsDataURL`
  // has no production call site left anywhere in the app, so injecting the
  // delay there pinned a path that no longer exists: the read never started,
  // and the test failed at its own harness rather than at an assertion. What is
  // asserted below - inline bytes, no hash - is unchanged.
  it("keeps a declared-BMP paste inline on the edit composer (format fallback)", async () => {
    const delayedRead = installDelayedArrayBufferRead();
    const onSubmit = vi.fn<(content: JsonContent) => void>();
    render(<InlineEditAttachmentHarness onSubmit={onSubmit} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    const bmp = new File([new Uint8Array([1, 2, 3])], "legacy.bmp", {
      type: "image/bmp",
    });

    fireEvent.paste(editor, { clipboardData: clipboardWithFiles([bmp]) });
    delayedRead.resolveNext(new Uint8Array([1, 2, 3]));
    await screen.findByRole("button", { name: "Open Image#1: legacy.bmp" });
    // Wait for the GATE, not the chip - the same two-state-updates gap the
    // storable-PNG sibling below documents. The fallback path takes it too:
    // `runImageIngest`'s `finally` decrements the pending count after the node
    // is inserted, so a synchronous click here raced the re-enable and the
    // click landed on a disabled button.
    const send = await screen.findByRole("button", { name: "Send edit" });
    await waitFor(() => {
      expect(send.getAttribute("disabled")).toBeNull();
    });
    fireEvent.click(send);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const atoms = collectImageAtoms(onSubmit.mock.calls[0][0]);
    expect(atoms).toEqual([
      expect.objectContaining({
        fileName: "legacy.bmp",
        b64content: "AQID",
        hash: null,
      }),
    ]);
  });

  // A storable PNG paste reads `file.arrayBuffer()` and `LandingImageWrite.put`s the
  // bytes; `FileReader` is not involved on any paste path any more. The
  // "blocked until it finishes" contract still holds; only the mechanism under
  // it changed, so the delay is injected at `arrayBuffer()`.
  it("blocks edit submission until a pasted image finishes reading", async () => {
    const delayedRead = installDelayedArrayBufferRead();
    const onSubmit = vi.fn<(content: JsonContent) => void>();
    render(<InlineEditAttachmentHarness onSubmit={onSubmit} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });

    fireEvent.paste(editor, {
      clipboardData: clipboardWithFiles([
        imageFile("delayed.png", [16, 17, 18]),
      ]),
    });

    const send = screen.getByRole("button", { name: "Send edit" });
    expect(send.getAttribute("disabled")).not.toBeNull();
    fireEvent.click(send);
    expect(onSubmit).not.toHaveBeenCalled();

    delayedRead.resolveNext(new Uint8Array([16, 17, 18]));
    await screen.findByRole("button", {
      name: "Open Image#1: delayed.png",
    });
    // Wait for the GATE, not for the chip. The node is inserted before
    // `runImageIngest`'s `finally` decrements the pending count, so the chip
    // appearing and the send button re-enabling are two different state
    // updates - and asserting the second synchronously after awaiting the
    // first raced the gap. That gap is real and correct: the button must stay
    // disabled until ingest has genuinely settled, which includes the
    // `LandingImageWrite.put` write, not just the byte read.
    const readySend = await screen.findByRole("button", { name: "Send edit" });
    await waitFor(() => {
      expect(readySend.getAttribute("disabled")).toBeNull();
    });
    fireEvent.click(readySend);

    const submitted = onSubmit.mock.calls[0][0];
    const atoms = collectImageAtoms(submitted);
    expect(atoms).toEqual([
      expect.objectContaining({
        fileName: "delayed.png",
        b64content: null,
      }),
    ]);
    const hash = atoms[0]?.hash;
    expect(hash).not.toBeNull();
    if (hash === null) return;
    expect(Array.from((await getImageBytes(hash)) ?? [])).toEqual([16, 17, 18]);
  });

  it("submits a synchronously validated rich paste immediately", async () => {
    const onSubmit = vi.fn<(content: JsonContent) => void>();
    render(<InlineEditAttachmentHarness onSubmit={onSubmit} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    const content = hashOnlyInlineEditContent();
    const html = buildComposerClipboardHtml(
      content,
      composerClipboardPlainText(content),
    );

    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      },
    });

    const readySend = screen.getByRole("button", { name: "Send edit" });
    expect(readySend.getAttribute("disabled")).toBeNull();
    fireEvent.click(readySend);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(collectImageAtoms(onSubmit.mock.calls[0][0])).toEqual([
      expect.objectContaining({
        id: "rich-paste",
        hash: "same-epic-hash",
        b64content: null,
      }),
    ]);
  });

  it.each([
    ["pending", "pending", true],
    ["stored", null, false],
  ] as const)(
    "holds Send edit while an edited message's file is %s",
    async (_label, uploadState, held) => {
      const actions = editingUserActions(INLINE_EDIT_INITIAL_CONTENT);
      const baseEditing = actions.editing;
      if (baseEditing === null) throw new Error("expected editing actions");
      const withFile: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "fileAttachment",
                attrs: {
                  id: "file-1",
                  hash: "a".repeat(64),
                  fileName: "report.pdf",
                  mediaType: "application/pdf",
                  size: 10,
                  uploadState,
                },
              },
            ],
          },
        ],
      };
      render(
        <TooltipProvider>
          <UserMessageBody
            message={{
              ...plainUserMessage("Edit this message"),
              structuredContent: INLINE_EDIT_INITIAL_CONTENT,
            }}
            actions={{
              ...actions,
              editing: {
                ...baseEditing,
                currentContent: withFile,
                canSubmit: true,
              },
            }}
          />
        </TooltipProvider>,
      );

      const send = await screen.findByRole("button", { name: "Send edit" });
      await waitFor(() => {
        expect(send.getAttribute("disabled") !== null).toBe(held);
      });
    },
  );

  function renderEditHeldByInstall(
    pending: boolean,
    onSubmit: () => void,
  ): void {
    const actions = editingUserActions(INLINE_EDIT_INITIAL_CONTENT);
    const { editing } = actions;
    if (editing === null) throw new Error("expected editing actions");
    render(
      <ChatSendOffReasonContext value="Preparing Claude Code… 40%">
        <TooltipProvider>
          <UserMessageBody
            message={plainUserMessage("Edit this message")}
            actions={{
              ...actions,
              editing: { ...editing, pending, onSubmit },
            }}
          />
        </TooltipProvider>
      </ChatSendOffReasonContext>,
    );
  }

  it("says why an edit cannot be sent, on a press and on the send key", async () => {
    const onSubmit = vi.fn();
    const toastsBefore = toast.getToasts().length;
    renderEditHeldByInstall(false, onSubmit);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    const send = screen.getByRole("button", { name: "Send edit" });
    expect(send.getAttribute("disabled")).toBeNull();
    expect(send.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(send);
    expect(toast.getToasts().slice(toastsBefore)).toHaveLength(1);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(toast.getToasts().slice(toastsBefore)).toEqual([
      expect.objectContaining({ title: "Preparing Claude Code… 40%" }),
      expect.objectContaining({ title: "Preparing Claude Code… 40%" }),
    ]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("gives no install reason while an edit is already being sent", async () => {
    const toastsBefore = toast.getToasts().length;
    renderEditHeldByInstall(true, () => undefined);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    const send = screen.getByRole("button", { name: "Send edit" });

    expect(send.getAttribute("disabled")).not.toBeNull();
    expect(send.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(send);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(toast.getToasts().slice(toastsBefore)).toEqual([]);
  });

  it("adds a dropped image to the inline edit attachment strip", async () => {
    render(<InlineEditAttachmentHarness onSubmit={() => undefined} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });
    const dropped = imageFile("dropped.png", [7, 8, 9]);

    fireEvent.drop(editor, {
      dataTransfer: dataTransferWithFiles([dropped]),
    });

    expect(
      await screen.findByRole("button", {
        name: "Open Image#1: dropped.png",
      }),
    ).not.toBeNull();
  });

  it("opens the image picker and attaches its selected file", async () => {
    const inputClick = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => undefined);
    const view = render(
      <InlineEditAttachmentHarness onSubmit={() => undefined} />,
    );
    await screen.findByRole("textbox", { name: "Edit message" });

    fireEvent.click(screen.getByRole("button", { name: "Attach image" }));
    expect(inputClick).toHaveBeenCalledTimes(1);

    const input =
      view.container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error("expected inline edit image input");
    fireEvent.change(input, {
      target: { files: [imageFile("picked.png", [10, 11, 12])] },
    });

    expect(
      await screen.findByRole("button", {
        name: "Open Image#1: picked.png",
      }),
    ).not.toBeNull();
  });

  it("discards an image read that resolves after edit cancellation", async () => {
    const delayedRead = installDelayedArrayBufferRead();
    render(<InlineEditAttachmentHarness onSubmit={() => undefined} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });

    fireEvent.paste(editor, {
      clipboardData: clipboardWithFiles([
        imageFile("discarded.png", [13, 14, 15]),
      ]),
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Reopen edit" }));
    await screen.findByRole("textbox", { name: "Edit message" });

    delayedRead.resolveNext(new Uint8Array([13, 14, 15]));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(screen.queryByRole("button", { name: /Open Image#/ })).toBeNull();
  });

  it("renders received agent messages as an expandable A2A card", () => {
    const { container } = render(
      <UserMessageBody
        actions={null}
        message={agentMessage("Investigate this failure.")}
      />,
    );

    // No hardcoded cap of its own (it used to carry
    // `max-w-[min(100%,48rem)]`) - it inherits the ancestor row's reading
    // width instead, matching the sent A2A card (`A2ASendToolSegment`),
    // which has no width wrapper at all. `attachments: []` on this fixture
    // leaves this wrapper as the render's only element.
    expect(container.firstElementChild?.className).toBe("w-full");

    // The direction label is for assistive tech only: the icon plus "from"
    // already say it, and the visible words were crowding the sender name out
    // of narrow headers.
    expect(screen.getByText("Received message").className).toContain("sr-only");
    expect(screen.getByText("from")).toBeTruthy();
    expect(screen.queryByText("from agent")).toBeNull();
    expect(screen.getByText("Review Agent")).toBeTruthy();
    expect(screen.getByText(/Investigate this failure/)).toBeTruthy();
    expect(screen.queryByText("Message")).toBeNull();
    // The arrival stamp trails the header - the one place a timeline is
    // hardest to reconstruct otherwise, since these rows have no human send
    // above them.
    expect(screen.getAllByTestId("chat-message-timestamp")).toHaveLength(1);
    // Reply-expected is a compact icon in the always-visible header; the
    // spelled-out line only appears once the card is expanded.
    expect(screen.getByRole("img", { name: "Reply expected" })).toBeTruthy();
    expect(screen.queryByText("Reply expected")).toBeNull();
    expect(screen.queryByText("reply expected")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Received message/ }));

    expect(screen.getByRole("button", { name: "Review Agent" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Reply expected" })).toBeTruthy();
    expect(screen.getByText("Reply expected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy message" })).toBeTruthy();
    expect(screen.queryByText("Message")).toBeNull();
    expect(
      screen
        .getByText("Investigate this failure.")
        .closest(".md-prose")
        ?.hasAttribute("data-quotable"),
    ).toBe(false);
  });

  // `AgentMessageDisplayView` is wired to `message.sentAt ?? message.createdAt`
  // rather than `createdAt` alone: a nested steer row's `createdAt` gets
  // re-anchored to its turn's start so it sorts contiguously with the turn
  // (a SORT position, not a send time), and `sentAt` is where the real
  // instant survives that re-anchor. `createdAt` and `sentAt` are set far
  // enough apart here that using the wrong one is not just wrong but
  // detectably wrong under `formatMessageTime`'s minute precision.
  it("stamps the received card with sentAt, not createdAt, when the two diverge", () => {
    const sentAt = Date.now() - 5 * 60_000;
    const createdAt = Date.now() - 20 * 60_000;
    render(
      <UserMessageBody
        actions={null}
        message={{
          ...agentMessage("Investigate this failure."),
          createdAt,
          sentAt,
        }}
      />,
    );

    const now = Date.now();
    const expected = formatMessageTime(sentAt, now);
    const wrongIfUsingCreatedAt = formatMessageTime(createdAt, now);
    expect(expected).not.toBe(wrongIfUsingCreatedAt);
    expect(screen.getByTestId("chat-message-timestamp").textContent).toBe(
      expected,
    );
  });

  it("parks a receipt jump for the sender's chat tile when the sender name is clicked", () => {
    const message = agentMessage("Investigate this failure.");
    render(<UserMessageBody actions={null} message={message} />);

    fireEvent.click(screen.getByRole("button", { name: "Review Agent" }));

    expect(tileNavigationMocks.openTile).toHaveBeenCalledTimes(1);
    expect(postedJumpForChat("agent-sender-1", "host-1")?.target).toEqual({
      kind: "receipt",
      messageId: message.id,
    });
  });

  describe("the sender's name as a drag source", () => {
    const SENDER = "agent-sender-1";

    afterEach(() => {
      openEpicHandleMocks.warm = null;
      coolAllEpics();
      peerMocks.byId = {};
    });

    /** The card in a chat tab of the task, which holds the sender's chat. */
    function renderInTab(message: ChatMessageModel) {
      warmEpic("epic-1", [chatProjection(SENDER, { hostId: "host-1" })]);
      openEpicHandleMocks.warm = __getOpenEpicRegistryForTests().peek("epic-1");
      const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
      render(
        <DragSurface onDrag={onDrag}>
          <EpicViewTabContext value="view-tab">
            <UserMessageBody actions={null} message={message} />
          </EpicViewTabContext>
        </DragSurface>,
      );
      return onDrag;
    }

    it.each([
      {
        sender: "a chat sender",
        surface: "gui" as const,
        place: "at the card that sent it",
        jump: { kind: "receipt", messageId: "message-1" },
      },
      {
        sender: "a terminal sender",
        surface: "tui" as const,
        place: "with no place in it",
        jump: undefined,
      },
    ])("drags $sender's tile $place", ({ surface, jump }) => {
      peerMocks.byId[SENDER] = {
        epicId: "epic-1",
        agentId: SENDER,
        hostId: "host-1",
        title: "Review Agent",
        surface,
        bot: null,
      };
      const onDrag = renderInTab(agentMessage("Investigate this failure."));

      dragWithMouse(
        screen.getByRole("button", { name: "Review Agent" }),
        document.body,
      );

      expect(onDrag.mock.calls).toMatchObject([
        [
          {
            kind: "sidebar-node",
            epicId: "epic-1",
            viewTabId: "view-tab",
            hostId: "host-1",
            nodeId: SENDER,
            chatRow: true,
            rowKind: null,
            jump,
          },
        ],
      ]);
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
    });

    it("opens the chat on a click and leaves the card folded", () => {
      const onDrag = renderInTab(agentMessage("Investigate this failure."));

      fireEvent.click(screen.getByRole("button", { name: "Review Agent" }));

      expect(tileNavigationMocks.openTile).toHaveBeenCalledOnce();
      expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
      expect(onDrag).not.toHaveBeenCalled();
    });
  });

  describe("cross-task senders", () => {
    const CROSS_ID = "agent-sender-cross";

    beforeEach(() => {
      navigationMocks.activateTabIntent.mockImplementation(activateFixtureTile);
      useSelectionAuthorityStore.setState({
        effectiveHostId: TAB_HOST_ID,
        servingPeer: { kind: "computer", hostId: TAB_HOST_ID },
      });
    });

    afterEach(() => {
      navigationMocks.activateTabIntent.mockReset();
      navigationMocks.navigateToTabIntent.mockClear();
      peerMocks.byId = {};
      peerMocks.origins = [];
    });

    function crossMessage(fromTitle: string | null): ChatMessageModel {
      const base = agentMessage("Reply from the other task.");
      return {
        ...base,
        agentSenderInfo: {
          agentId: CROSS_ID,
          senderTitle: fromTitle,
          expectReply: true,
          responseId: "response-1",
        },
        agentMessage: {
          kind: "agent",
          content: AGENT_CONTENT,
          fromAgentId: CROSS_ID,
          senderTitle: fromTitle,
          senderHarnessId: "codex",
          reply: { expectsReply: true, responseId: "response-1" },
        },
      };
    }

    it("shows the resolved title and opens the OTHER task on its host, parking a receipt jump", () => {
      peerMocks.byId[CROSS_ID] = {
        epicId: "epic-2",
        agentId: CROSS_ID,
        hostId: "host-2",
        title: "Cross Task Sender",
        surface: "gui",
        bot: null,
      };
      const message = crossMessage(null);
      render(<UserMessageBody actions={null} message={message} />);

      // The received card anchors a fork lookup to its own message id.
      expect(peerMocks.origins).toContainEqual({
        agentId: CROSS_ID,
        origin: { direction: "received", messageId: message.id },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Cross Task Sender" }),
      );

      expectCrossTaskActivation({
        id: CROSS_ID,
        type: "chat",
        hostId: "host-2",
      });
      expect(postedJumpForChat(CROSS_ID, "host-2")?.target).toEqual({
        kind: "receipt",
        messageId: message.id,
      });
    });

    describe("the sender's picture in the card's header", () => {
      const WARM_EPIC_ID = "epic-warm-marks";
      /** The host the resolved sender lives on; a row the task holds for it is on this host too. */
      const PEER_HOST_ID = "host-2";

      afterEach(() => {
        openEpicHandleMocks.warm = null;
        coolAllEpics();
      });

      function senderHeader(): HTMLElement {
        const header = screen.getByText("Received message").parentElement;
        if (header === null) throw new Error("the card has no header");
        return header;
      }

      function pictureOf(): HTMLElement {
        return within(senderHeader()).getByTestId("a2a-peer-picture");
      }

      /** The sender resolves to a chat of `epicId`; the open task holds `chats`. */
      function resolveSender(
        epicId: string,
        chats: ReadonlyArray<ChatProjection>,
      ) {
        warmEpic(WARM_EPIC_ID, chats);
        openEpicHandleMocks.warm =
          __getOpenEpicRegistryForTests().peek(WARM_EPIC_ID);
        peerMocks.byId[CROSS_ID] = {
          epicId,
          agentId: CROSS_ID,
          hostId: PEER_HOST_ID,
          title: "Cross Task Sender",
          surface: "gui",
          bot: null,
        };
        render(<UserMessageBody actions={null} message={crossMessage(null)} />);
      }

      it("is the robot glyph for a sender the open task does not hold", () => {
        resolveSender("epic-2", [
          chatProjection("another-chat", { chatKind: "bot" }),
        ]);

        expect(pictureOf().querySelector("svg.lucide-bot")).not.toBeNull();
        expect(within(pictureOf()).queryByTestId("worker-mark")).toBeNull();
      });

      it("is the sender bot's own mascot, not the robot glyph", () => {
        resolveSender(WARM_EPIC_ID, [
          chatProjection(CROSS_ID, { chatKind: "bot", hostId: PEER_HOST_ID }),
        ]);

        expect(
          within(pictureOf()).getByTestId(`bot-mascot-${CROSS_ID}`),
        ).toBeTruthy();
        expect(pictureOf().querySelector("svg.lucide-bot")).toBeNull();
        expect(
          screen.getByRole("button", { name: "Cross Task Sender" }),
        ).toBeTruthy();
      });

      it("is the robot glyph for a sender whose chat id is held on another host", () => {
        resolveSender(WARM_EPIC_ID, [
          chatProjection(CROSS_ID, { chatKind: "bot", hostId: "host-other" }),
        ]);

        expect(pictureOf().querySelector("svg.lucide-bot")).not.toBeNull();
        expect(
          within(pictureOf()).queryByTestId(`bot-mascot-${CROSS_ID}`),
        ).toBeNull();
      });

      it("is the worker mark for a worker sender", () => {
        resolveSender(WARM_EPIC_ID, [
          chatProjection(CROSS_ID, { chatKind: "agent", hostId: PEER_HOST_ID }),
        ]);

        expect(within(pictureOf()).getByTestId("worker-mark")).toBeTruthy();
        expect(pictureOf().querySelector("svg.lucide-bot")).toBeNull();
      });

      it("is the thread mark for a thread sender", () => {
        resolveSender(WARM_EPIC_ID, [
          chatProjection(CROSS_ID, {
            chatKind: "thread",
            hostId: PEER_HOST_ID,
          }),
        ]);

        expect(within(pictureOf()).getByTestId("thread-mark")).toBeTruthy();
        expect(pictureOf().querySelector("svg.lucide-bot")).toBeNull();
      });

      it("replaces the inbox icon the header carried", () => {
        resolveSender("epic-2", []);

        expect(senderHeader().querySelector("svg.lucide-inbox")).toBeNull();
      });
    });

    it("renders the stamped title as plain text when the peer cannot be resolved", () => {
      peerMocks.byId[CROSS_ID] = null;
      render(
        <UserMessageBody
          actions={null}
          message={crossMessage("Stamped Title")}
        />,
      );

      expect(screen.getByText("Stamped Title")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Stamped Title" }),
      ).toBeNull();
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
      expect(navigationMocks.activateTabIntent).not.toHaveBeenCalled();
    });
  });

  describe("a peer cannot be shown as Traycer", () => {
    const CROSS_ID = "agent-sender-cross";

    afterEach(() => {
      selectorMocks.localTitle = "Review Agent";
      peerMocks.byId = {};
    });

    /** A received message whose stored sender titles are `stored`. */
    function receivedFrom(
      agentId: string,
      stored: string | null,
    ): ChatMessageModel {
      const base = agentMessage("Hello from a peer.");
      return {
        ...base,
        agentSenderInfo: {
          agentId,
          senderTitle: stored,
          expectReply: false,
          responseId: "response-1",
        },
        agentMessage: {
          kind: "agent",
          content: AGENT_CONTENT,
          fromAgentId: agentId,
          senderTitle: stored,
          senderHarnessId: "codex",
          reply: { expectsReply: false },
        },
      };
    }

    it("shows a same-task peer titled Traycer by its short id", () => {
      selectorMocks.localTitle = "Traycer";

      render(
        <UserMessageBody
          actions={null}
          message={receivedFrom("agent-sender-1", null)}
        />,
      );

      expect(screen.queryByText("Traycer")).toBeNull();
      expect(screen.getByText("agent-se…")).toBeTruthy();
    });

    it("shows a stored title that reads as Traycer's by the short id when no peer resolves", () => {
      peerMocks.byId[CROSS_ID] = null;

      render(
        <UserMessageBody
          actions={null}
          message={receivedFrom(CROSS_ID, "Traycer (agent traycer:system)")}
        />,
      );

      expect(screen.queryByText(/traycer:system/)).toBeNull();
      expect(screen.getByText("agent-se…")).toBeTruthy();
    });

    it("keeps an ordinary title on the same-task path", () => {
      selectorMocks.localTitle = "Builder";

      render(
        <UserMessageBody
          actions={null}
          message={receivedFrom("agent-sender-1", null)}
        />,
      );

      expect(screen.getByText("Builder")).toBeTruthy();
    });

    it("still draws Traycer's own message as Traycer's notice, not as a peer's card", () => {
      const message = receivedFrom(TRAYCER_SYSTEM_SENDER_AGENT_ID, "Traycer");

      render(
        <UserMessageBody
          actions={null}
          message={{ ...message, content: "A decision for you." }}
        />,
      );

      expect(screen.getByText("From Traycer")).toBeTruthy();
      expect(screen.queryByText("Received message")).toBeNull();
    });
  });

  it("opens received A2A cards through the provider store", () => {
    const message = agentMessage("Investigate this externally opened card.");
    render(
      <>
        <OpenReceivedA2AButton
          label="Open received A2A"
          messageId={message.id}
        />
        <UserMessageBody actions={null} message={message} />
      </>,
    );

    expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open received A2A" }));

    expect(screen.getByRole("button", { name: "Copy message" })).toBeTruthy();
  });

  it("opens received A2A cards through find-force and releases on manual collapse", () => {
    const message = agentMessage("Investigate this find-forced card.");
    render(
      <>
        <ForceReceivedA2AButton
          label="Force received A2A"
          messageId={message.id}
        />
        <UserMessageBody actions={null} message={message} />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Force received A2A" }));

    expect(screen.getByRole("button", { name: "Copy message" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Received message/ }));

    expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
  });

  it("copies structured user messages as rich composer clipboard content", async () => {
    const clipboard = installRichClipboardMock();
    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("merged fallback"),
              structuredContent: STRUCTURED_USER_CONTENT,
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      const html = await payload["text/html"].text();
      const plainText = await payload["text/plain"].text();
      expect(parseComposerClipboardHtml(html)).toEqual(STRUCTURED_USER_CONTENT);
      expect(plainText).toBe(
        [
          "/implement preserve @src/app.tsx",
          "",
          "- bullet one",
          "- bullet two",
        ].join("\n"),
      );
      expect(clipboard.writeText).not.toHaveBeenCalled();
    } finally {
      clipboard.restore();
    }
  });

  it("copies a message's chips as their labels, a file as its name without the size", async () => {
    const clipboard = installRichClipboardMock();
    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("merged fallback"),
              structuredContent: CHIP_COPY_EXAMPLE,
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      expect(await payload["text/plain"].text()).toBe(
        "/review Compare Image#1 with @src/app.tsx and attach notes.pdf for the reviewer.",
      );
    } finally {
      clipboard.restore();
    }
  });

  it("copies an unavailable external attachment as its filename in whole-message text", async () => {
    const clipboard = installRichClipboardMock();
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Review this upload: ",
              marks: [{ type: "bold" }],
            },
            {
              type: "externalUnavailableAttachment",
              attrs: {
                id: "external-file-1",
                fileName: "design.pdf",
                mediaType: "application/pdf",
                size: 4096,
                availability: "unavailable",
              },
            },
            { type: "text", text: " and see " },
            {
              type: "fileAttachment",
              attrs: {
                id: "file-2",
                hash: "ab".repeat(32),
                fileName: "notes.pdf",
                mediaType: "application/pdf",
                size: 2048,
              },
            },
          ],
        },
      ],
    };

    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("merged fallback"),
              structuredContent: content,
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      expect(await payload["text/plain"].text()).toBe(
        "Review this upload: design.pdf and see notes.pdf",
      );
      const html = await payload["text/html"].text();
      expect(parseComposerClipboardHtml(html)).toEqual({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Review this upload: ",
                marks: [{ type: "bold" }],
              },
              { type: "text", text: "design.pdf" },
              { type: "text", text: " and see " },
              {
                type: "fileAttachment",
                attrs: {
                  id: "file-2",
                  hash: "ab".repeat(32),
                  fileName: "notes.pdf",
                  mediaType: "application/pdf",
                  size: 2048,
                },
              },
            ],
          },
        ],
      });
      expect(clipboard.writeText).not.toHaveBeenCalled();
    } finally {
      clipboard.restore();
    }
  });

  it("shows an external human sender's name and provider mark", () => {
    render(
      <UserMessageBody
        actions={null}
        message={{
          ...plainUserMessage("A human message"),
          externalMessage: {
            sender: { displayName: "Ada Lovelace", provider: "slack" },
            replyable: true,
            late: false,
          },
          structuredContent: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "A human message" }],
              },
            ],
          },
        }}
      />,
    );

    expect(screen.getByText("Ada Lovelace")).not.toBeNull();
    expect(screen.getByRole("img", { name: "Slack" })).not.toBeNull();
    expect(screen.getByText("A human message")).not.toBeNull();
  });

  it("names an outside comment's thread by its short name, not its project", () => {
    render(
      <UserMessageBody
        actions={null}
        message={{
          ...plainUserMessage("A comment"),
          externalMessage: {
            sender: {
              displayName: "Ada Lovelace",
              provider: "jira",
              detail: "in Acme's Jira",
            },
            replyable: true,
            late: false,
            place: {
              id: "10000",
              name: "KAN project",
              kind: "project",
              shared: false,
              thread: "10042",
              threadTitle: "KAN-9 Checkout is down",
              threadReference: "KAN-9",
              message: "10100",
              asked: true,
              botsInARow: null,
              url: null,
            },
          },
          structuredContent: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "A comment" }],
              },
            ],
          },
        }}
      />,
    );

    expect(
      screen.getByText("Ada Lovelace").closest("[data-chat-find-unit]")
        ?.textContent,
    ).toBe("Ada Lovelace · KAN-9");
  });

  it("labels a blank-name external system event and renders and copies its unavailable file", async () => {
    const clipboard = installRichClipboardMock();
    try {
      render(
        <UserMessageBody
          actions={null}
          message={{
            ...plainUserMessage("A file arrived"),
            externalMessage: {
              sender: { displayName: "  ", provider: "slack" },
              replyable: false,
              late: false,
            },
            structuredContent: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "Uploaded: " },
                    {
                      type: "externalUnavailableAttachment",
                      attrs: {
                        id: "external-file-1",
                        fileName: "design.pdf",
                        mediaType: "application/pdf",
                        size: 4096,
                        availability: "unavailable",
                      },
                    },
                  ],
                },
              ],
            },
          }}
        />,
      );

      expect(screen.getByText("Slack · Event")).not.toBeNull();
      expect(screen.getByRole("img", { name: "Slack" })).not.toBeNull();
      expect(screen.getByText("File unavailable")).not.toBeNull();
      expect(
        screen.getByLabelText("design.pdf, file unavailable"),
      ).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      expect(await payload["text/plain"].text()).toBe("Uploaded: design.pdf");
    } finally {
      clipboard.restore();
    }
  });

  it("separates adjacent unavailable files when the whole message is copied", async () => {
    const clipboard = installRichClipboardMock();
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            unavailableAttachment("missing-a", "report.pdf"),
            unavailableAttachment("missing-b", "notes.txt"),
            { type: "text", text: " now" },
          ],
        },
      ],
    };

    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("merged fallback"),
              structuredContent: content,
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      expect(await payload["text/plain"].text()).toBe(
        "See report.pdf notes.txt now",
      );
      const html = await payload["text/html"].text();
      expect(parseComposerClipboardHtml(html)).toEqual({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "See " },
              { type: "text", text: "report.pdf" },
              { type: "text", text: " " },
              { type: "text", text: "notes.txt" },
              { type: "text", text: " now" },
            ],
          },
        ],
      });
    } finally {
      clipboard.restore();
    }
  });

  it("separates a held file from missing files when the whole message is copied", async () => {
    const clipboard = installRichClipboardMock();
    const kept = heldFileAttachment("held-file", "kept.pdf");
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            unavailableAttachment("missing-a", "report.pdf"),
            kept,
            unavailableAttachment("missing-b", "notes.txt"),
          ],
        },
      ],
    };

    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("merged fallback"),
              structuredContent: content,
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      expect(await payload["text/plain"].text()).toBe(
        "report.pdf kept.pdf notes.txt",
      );
      const html = await payload["text/html"].text();
      expect(parseComposerClipboardHtml(html)).toEqual({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "report.pdf" },
              { type: "text", text: " " },
              kept,
              { type: "text", text: " " },
              { type: "text", text: "notes.txt" },
            ],
          },
        ],
      });
    } finally {
      clipboard.restore();
    }
  });

  // The copy path resolves bytes through the CHAT attachment reader
  // (`useChatAttachmentByteReader`), not through a synchronous doc-map presence
  // pre-check: chat image bytes live on the chat plane now, so presence is not
  // answerable without a round trip and the reader's own timeout is what keeps
  // a Cmd+C from hanging. These two tests pin that mechanism.
  it("re-inlines hash-only image bytes as b64content on copy when the chat reader resolves them", async () => {
    const imageBytes = new Uint8Array([10, 20, 30]);
    const imageHash = "resolved-image-hash";
    attachmentMocks.readChatBytes.mockImplementation((hash: string) =>
      Promise.resolve(hash === imageHash ? imageBytes : null),
    );
    const clipboard = installRichClipboardMock();
    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("with image"),
              structuredContent: hashOnlyImageMessageContent(imageHash),
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      expect(attachmentMocks.readChatBytes).toHaveBeenCalledWith(imageHash);
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      const copied = parseComposerClipboardHtml(
        await payload["text/html"].text(),
      );
      expect(copied).toEqual({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "copied-image",
                  fileName: "shot.png",
                  b64content: bytesToBase64(imageBytes),
                  mimeType: "image/png",
                  size: 3,
                },
              },
              { type: "text", text: " look" },
            ],
          },
        ],
      });
    } finally {
      clipboard.restore();
    }
  });

  it("leaves a dangling hash-only image out of the copy when the chat reader misses", async () => {
    const imageHash = "dangling-image-hash";
    // A miss - the host answered `missing` and the doc replica had nothing
    // either, which the reader collapses to `null`.
    attachmentMocks.readChatBytes.mockResolvedValue(null);
    const clipboard = installRichClipboardMock();
    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("dangling image"),
              structuredContent: hashOnlyImageMessageContent(imageHash),
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      await waitFor(() => {
        expect(clipboard.write).toHaveBeenCalledTimes(1);
      });
      expect(attachmentMocks.readChatBytes).toHaveBeenCalledWith(imageHash);
      const payload = clipboard.payloads[0];
      expect(payload).toBeDefined();
      const copied = parseComposerClipboardHtml(
        await payload["text/html"].text(),
      );
      expect(copied).toEqual({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: " look" }] },
        ],
      });
    } finally {
      clipboard.restore();
    }
  });

  it("toasts Images weren't copied when rich clipboard write fails on an image-bearing message", async () => {
    reportableErrorToastMock.mockClear();
    const clipboard = installRichClipboardMock();
    clipboard.write.mockRejectedValue(new Error("clipboard write denied"));
    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("with image"),
              structuredContent: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      imageNode("img-copy", "shot.png"),
                      { type: "text", text: " caption" },
                    ],
                  },
                ],
              },
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      await waitFor(() => {
        expect(clipboard.writeText).toHaveBeenCalled();
      });
      expect(reportableErrorToastMock).toHaveBeenCalledWith(
        "Images weren't copied",
        {
          description:
            "The text was copied, but this device couldn't place the images on the clipboard.",
        },
        {
          title: "Images were not copied",
          message: null,
          code: null,
          source: "Message",
        },
      );
    } finally {
      clipboard.restore();
    }
  });

  it("does not toast Images weren't copied when rich clipboard write fails on text-only content", async () => {
    reportableErrorToastMock.mockClear();
    const clipboard = installRichClipboardMock();
    clipboard.write.mockRejectedValue(new Error("clipboard write denied"));
    try {
      render(
        <TooltipProvider>
          <UserMessageBody
            actions={null}
            message={{
              ...plainUserMessage("text only"),
              structuredContent: STRUCTURED_USER_CONTENT,
            }}
          />
        </TooltipProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      await waitFor(() => {
        expect(clipboard.writeText).toHaveBeenCalled();
      });
      expect(reportableErrorToastMock).not.toHaveBeenCalledWith(
        "Images weren't copied",
        expect.anything(),
        expect.anything(),
      );
    } finally {
      clipboard.restore();
    }
  });

  describe("copying images on a shell that reads the clipboard quietly", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      reportableErrorToastMock.mockClear();
      // A window behind another leaves the images out of the copy.
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function renderOnQuietShell(content: JsonContent): RichClipboardMock {
      const clipboard = installRichClipboardMock();
      onTestFinished(clipboard.restore);
      // The clipboard still holds the message's text when the images arrive.
      // Answered without reading a Blob back, which the fake clock cannot flush.
      clipboard.readText.mockResolvedValue(composerClipboardPlainText(content));
      render(
        <RunnerHostContext
          value={createFakeRunnerHost({ readsClipboardQuietly: true })}
        >
          <TooltipProvider>
            <UserMessageBody
              actions={null}
              message={{
                ...plainUserMessage("with image"),
                structuredContent: content,
              }}
            />
          </TooltipProvider>
        </RunnerHostContext>,
      );
      return clipboard;
    }

    function holdImageRead() {
      const read = Promise.withResolvers<Uint8Array<ArrayBuffer> | null>();
      attachmentMocks.readChatBytes.mockImplementation(() => read.promise);
      return read;
    }

    async function pressCopy(): Promise<HTMLElement> {
      const button = screen.getByRole("button", { name: "Copy message" });
      fireEvent.click(button);
      await act(() => vi.advanceTimersByTimeAsync(0));
      return button;
    }

    function toastTitlesSince(count: number) {
      return toast
        .getToasts()
        .slice(count)
        .map((shown) => ("title" in shown ? shown.title : undefined));
    }

    it("shows the button busy while the images are fetched, then Copied", async () => {
      const read = holdImageRead();
      renderOnQuietShell(hashOnlyImageMessageContent("held-hash"));

      const button = await pressCopy();

      expect(button).toHaveProperty("disabled", true);
      expect(button.querySelector(".lucide-copy")).toBeNull();
      expect(button.textContent).not.toBe("");
      await act(async () => {
        read.resolve(new Uint8Array([10, 20, 30]));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole("button", { name: "Copied" })).toHaveProperty(
        "disabled",
        false,
      );
    });

    it("says a slow fetch is copying, then that the images were copied", async () => {
      const read = holdImageRead();
      renderOnQuietShell(hashOnlyImageMessageContent("slow-hash"));
      const toastsBefore = toast.getToasts().length;
      await pressCopy();

      await act(() => vi.advanceTimersByTimeAsync(1000));

      expect(toastTitlesSince(toastsBefore)).toEqual(["Copying 1 image…"]);
      await act(async () => {
        read.resolve(new Uint8Array([10, 20, 30]));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(toastTitlesSince(toastsBefore)).toEqual(["Images copied"]);
    });

    it("says how many images did not arrive", async () => {
      attachmentMocks.readChatBytes.mockImplementation((hash) =>
        hash === "arrives"
          ? Promise.resolve(new Uint8Array([10, 20, 30]))
          : new Promise(() => undefined),
      );
      renderOnQuietShell({
        type: "doc",
        content: ["arrives", "never-arrives"].flatMap(
          (hash) => hashOnlyImageMessageContent(hash).content ?? [],
        ),
      });
      await pressCopy();

      await act(() =>
        vi.advanceTimersByTimeAsync(CHAT_ATTACHMENT_READ_TIMEOUT_MS),
      );

      expect(reportableErrorToastMock).toHaveBeenCalledExactlyOnceWith(
        "1 of 2 images weren't copied",
        { description: "The text and the other images were copied." },
        expect.anything(),
      );
    });

    it("ticks and warns, with nothing to report, when the window was left before the images arrived", async () => {
      const read = holdImageRead();
      renderOnQuietShell(hashOnlyImageMessageContent("left-window-hash"));
      const toastsBefore = toast.getToasts().length;
      await pressCopy();
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
      window.dispatchEvent(new Event("blur"));

      await act(async () => {
        read.resolve(new Uint8Array([10, 20, 30]));
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
      const shown = toast.getToasts().slice(toastsBefore);
      expect(shown).toMatchObject([
        {
          type: "warning",
          title: "The image wasn't copied",
          description: "The text was copied. Copy again to get the images.",
        },
      ]);
      expect(shown[0]).not.toHaveProperty("action");
      expect(reportableErrorToastMock).not.toHaveBeenCalled();
    });

    it("says and ticks nothing when something newer was copied meanwhile", async () => {
      const read = holdImageRead();
      const clipboard = renderOnQuietShell(
        hashOnlyImageMessageContent("replaced-hash"),
      );
      const toastsBefore = toast.getToasts().length;
      await pressCopy();
      await act(() => vi.advanceTimersByTimeAsync(1000));
      clipboard.readText.mockResolvedValue("something newer");

      await act(async () => {
        read.resolve(new Uint8Array([10, 20, 30]));
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(
        screen.getByRole("button", { name: "Copy message" }),
      ).toHaveProperty("disabled", false);
      expect(toastTitlesSince(toastsBefore)).toEqual([]);
      expect(reportableErrorToastMock).not.toHaveBeenCalled();
    });

    it("starts no second copy from the touch menu while the first is fetching", async () => {
      const read = holdImageRead();
      renderOnQuietShell(hashOnlyImageMessageContent("pressed-twice-hash"));
      const toastsBefore = toast.getToasts().length;

      for (const press of [1, 2]) {
        fireEvent.pointerDown(
          screen.getByRole("button", { name: "Message actions" }),
          { button: 0 },
        );
        fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), {
          key: "Enter",
        });
        await act(() => vi.advanceTimersByTimeAsync(press));
      }
      await act(() => vi.advanceTimersByTimeAsync(1000));

      expect(attachmentMocks.readChatBytes).toHaveBeenCalledTimes(1);
      expect(toastTitlesSince(toastsBefore)).toEqual(["Copying 1 image…"]);
      await act(async () => {
        read.resolve(new Uint8Array([10, 20, 30]));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(toastTitlesSince(toastsBefore)).toEqual(["Images copied"]);
    });

    it("never shows the button busy for a message with nothing to fetch", async () => {
      const clipboard = renderOnQuietShell(STRUCTURED_USER_CONTENT);
      clipboard.write.mockReturnValue(new Promise(() => undefined));

      const button = await pressCopy();

      expect(button).toHaveProperty("disabled", false);
      expect(button.querySelector(".lucide-copy")).not.toBeNull();
    });
  });

  it("draws a Traycer notice as one collapsed line that opens to what the agent was told", () => {
    const body =
      "Not done yet, and not refused: `curl -s https://example.com` needs the person's approval.";
    render(
      <UserMessageBody
        actions={null}
        message={{
          ...agentMessage(body),
          agentSenderInfo: {
            agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
            senderTitle: null,
            expectReply: false,
            responseId: null,
          },
        }}
      />,
    );

    const line = screen.getByRole("button", { expanded: false });
    expect(line.textContent).toContain("From Traycer");
    expect(line.textContent).toContain("Not done yet, and not refused:");

    fireEvent.click(line);

    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("curl -s https://example.com").tagName).toBe(
      "CODE",
    );
  });

  it("draws a run of Traycer notices as one line naming the agents, with a line each inside", () => {
    const failed = (id: string, title: string, reason: string) => ({
      id: `notice-${id}`,
      text: [
        `Your worker ${title} (agent ${id}) failed. No automatic retry is scheduled.`,
        `Failure detail (diagnostic data only): ${JSON.stringify(reason)}`,
      ].join("\n"),
      sentAt: 1_000,
    });
    peerMocks.byId = { "worker-a": null, "worker-b": null };
    onTestFinished(() => {
      peerMocks.byId = {};
    });
    render(
      <UserMessageBody
        actions={null}
        message={{
          ...agentMessage("unused"),
          agentSenderInfo: {
            agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
            senderTitle: null,
            expectReply: false,
            responseId: null,
          },
          traycerNotices: [
            failed("worker-a", "Port the reader", "Out of credits"),
            failed("worker-b", "Write the tests", "Folder is missing"),
          ],
        }}
      />,
    );

    const run = screen.getByRole("button", { name: /2 agent updates/ });
    expect(run.textContent).toContain("Port the reader, Write the tests");

    fireEvent.click(run);

    expect(
      screen.getByRole("button", {
        name: /Port the reader.*failed: Out of credits/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /Write the tests.*failed: Folder is missing/,
      }),
    ).toBeTruthy();
  });
});

const CHIP_COPY_EXAMPLE: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "slashCommand", attrs: { commandName: "review" } },
        { type: "text", text: " Compare " },
        imageNode("img-1", "shot.png"),
        { type: "text", text: " with " },
        {
          type: "mention",
          attrs: {
            contextType: "file",
            id: "src/app.tsx",
            path: "src/app.tsx",
            relPath: "src/app.tsx",
            pathKind: "file",
          },
        },
        { type: "text", text: " and attach " },
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            hash: "ab".repeat(32),
            fileName: "notes.pdf",
            mediaType: "application/pdf",
            size: 48213,
          },
        },
        { type: "text", text: " for the reviewer." },
      ],
    },
  ],
};

function heldFileAttachment(id: string, fileName: string): JsonContent {
  return {
    type: "fileAttachment",
    attrs: {
      id,
      hash: "ab".repeat(32),
      fileName,
      mediaType: "application/pdf",
      size: 12,
    },
  };
}

function unavailableAttachment(id: string, fileName: string): JsonContent {
  return {
    type: "externalUnavailableAttachment",
    attrs: {
      id,
      fileName,
      mediaType: "application/pdf",
      size: 4096,
      availability: "unavailable",
    },
  };
}

function imageNode(id: string, fileName: string): JsonContent {
  // A REAL base64 payload, not the bare id: `reingestPendingImages` now
  // runs on every editor mount and decodes any surviving `b64content` node
  // through `decodeValidatedPastedImage`, which rejects a non-base64 string
  // (the bare id used to contain a `-`, which is not in the standard
  // alphabet) as corrupted and REMOVES the node - which is a real behaviour
  // this fixture would otherwise be triggering by accident, not testing.
  return {
    type: "imageAttachment",
    attrs: {
      id,
      fileName,
      b64content: btoa(id),
      mimeType: "image/png",
      size: id.length,
    },
  };
}

function imageAttachment(name: string) {
  return {
    kind: "image" as const,
    hash: null,
    mediaType: "image/png",
    dataUrl: "data:image/png;base64,aW1hZ2U=",
    name,
    size: 128,
  };
}

function displayUserActions(handlers: {
  readonly onEdit: (() => void) | null;
  readonly onDeleteRequest: (() => void) | null;
}): ChatMessageUserActions {
  return {
    type: "user",
    deliveryPhase: null,
    enabled: true,
    confirmingDelete: false,
    editing: null,
    onEdit: handlers.onEdit,
    onDeleteRequest: handlers.onDeleteRequest,
    onDeleteConfirm: () => undefined,
    onDeleteCancel: () => undefined,
  };
}

function hashOnlyInlineEditContent(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "rich-paste",
              fileName: "rich-paste.png",
              b64content: null,
              hash: "same-epic-hash",
              mimeType: "image/png",
              size: 3,
            },
          },
          { type: "text", text: " pasted" },
        ],
      },
    ],
  };
}

function hashOnlyImageMessageContent(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "copied-image",
              fileName: "shot.png",
              b64content: null,
              hash,
              mimeType: "image/png",
              size: 3,
            },
          },
          { type: "text", text: " look" },
        ],
      },
    ],
  };
}

function InlineEditAttachmentHarness(props: {
  readonly onSubmit: (content: JsonContent) => void;
}): ReactNode {
  const [editing, setEditing] = useState(true);
  const [content, setContent] = useState(INLINE_EDIT_INITIAL_CONTENT);
  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => {
          setContent(INLINE_EDIT_INITIAL_CONTENT);
          setEditing(true);
        }}
      >
        Reopen edit
      </button>
    );
  }
  const actions = editingUserActions(INLINE_EDIT_INITIAL_CONTENT);
  const baseEditing = actions.editing;
  if (baseEditing === null) throw new Error("expected editing actions");
  return (
    <TooltipProvider>
      <UserMessageBody
        message={{
          ...plainUserMessage("Edit this message"),
          structuredContent: INLINE_EDIT_INITIAL_CONTENT,
        }}
        actions={{
          ...actions,
          editing: {
            ...baseEditing,
            initialContent: INLINE_EDIT_INITIAL_CONTENT,
            currentContent: content,
            canSubmit: true,
            onSnapshot: (nextContent) => setContent(nextContent),
            onSubmit: () => props.onSubmit(content),
            onCancel: () => {
              setContent(INLINE_EDIT_INITIAL_CONTENT);
              setEditing(false);
            },
          },
        }}
      />
    </TooltipProvider>
  );
}

function imageFile(name: string, bytes: ReadonlyArray<number>): File {
  return new File([new Uint8Array(bytes)], name, { type: "image/png" });
}

function clipboardWithFiles(files: ReadonlyArray<File>) {
  return {
    files,
    items: files.map((file) => ({
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    })),
    types: ["Files"],
    getData: () => "",
  };
}

function dataTransferWithFiles(files: ReadonlyArray<File>) {
  return {
    files,
    items: [],
    types: ["Files"],
    dropEffect: "none",
    getData: () => "",
  };
}

interface DelayedArrayBufferReadControl {
  readonly resolveNext: (bytes: Uint8Array) => void;
}

/**
 * Hold a paste's byte read open so the gate it arms can be observed.
 *
 * This is now the ONLY read seam in the composer: every paste reads
 * `file.arrayBuffer()`, whatever its declared type, and the hash-vs-inline
 * verdict is taken afterwards from what the preparer could actually encode.
 * Its former twin injected at `FileReader.readAsDataURL` for the format
 * fallback; that was retired with the last production call site of
 * `FileReader`, so the fallback test drives this seam too.
 */
function installDelayedArrayBufferRead(): DelayedArrayBufferReadControl {
  const pending: Array<(value: ArrayBuffer) => void> = [];
  vi.spyOn(File.prototype, "arrayBuffer").mockImplementation(function (
    this: File,
  ) {
    return new Promise<ArrayBuffer>((resolve) => {
      pending.push(resolve);
    });
  });
  return {
    resolveNext: (bytes) => {
      const resolve = pending.shift();
      if (resolve === undefined) {
        throw new Error("expected pending arrayBuffer read");
      }
      resolve(bytes.buffer as ArrayBuffer);
    },
  };
}

interface RichClipboardMock {
  readonly payloads: Record<string, Blob>[];
  readonly write: Mock<(items: ClipboardItem[]) => Promise<void>>;
  readonly writeText: Mock<(value: string) => Promise<void>>;
  readonly readText: Mock<() => Promise<string>>;
  readonly restore: () => void;
}

function installRichClipboardMock(): RichClipboardMock {
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    "clipboard",
  );
  const clipboardItemDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "ClipboardItem",
  );
  const payloads: Record<string, Blob>[] = [];
  class MockClipboardItem {
    constructor(items: Record<string, Blob>) {
      payloads.push(items);
    }
  }
  const write = vi.fn((_items: ClipboardItem[]) => Promise.resolve());
  const writeText = vi.fn((_value: string) => Promise.resolve());
  const readText = vi.fn(() => Promise.resolve(""));
  Object.defineProperty(globalThis, "ClipboardItem", {
    configurable: true,
    writable: true,
    value: MockClipboardItem,
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    writable: true,
    value: { write, writeText, readText },
  });

  return {
    payloads,
    write,
    writeText,
    readText,
    restore: () => {
      restoreProperty(globalThis, "ClipboardItem", clipboardItemDescriptor);
      restoreProperty(navigator, "clipboard", clipboardDescriptor);
    },
  };
}

function restoreProperty(
  target: object,
  key: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, descriptor);
}

/** jsdom lays nothing out, so content is made taller than the fold here. */
function withOverflowingContent(run: () => void): void {
  const scrollHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollHeight",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get: () => 600,
  });

  try {
    run();
  } finally {
    if (scrollHeight === undefined) {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    } else {
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollHeight",
        scrollHeight,
      );
    }
  }
}

function renderUserRow(
  message: ChatMessageModel,
  actions: ChatMessageUserActions | null,
): void {
  render(
    <ChatMessage
      message={message}
      actions={actions}
      backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
      nextStepActions={null}
    />,
  );
}

describe("<UserMessageBody /> a message from a place outside", () => {
  afterEach(cleanup);

  const PLACE: NonNullable<
    NonNullable<ChatMessageModel["externalMessage"]>["place"]
  > = {
    id: "C-eng",
    name: "#eng",
    kind: "public",
    shared: false,
    thread: null,
    threadTitle: null,
    message: "vendor-1",
    asked: true,
    url: null,
    botsInARow: null,
  };

  const SLACK_PRIYA = { displayName: "Priya Shah", provider: "slack" };
  const GITHUB_PRIYA = {
    displayName: "Priya Shah",
    provider: "github",
    detail: "Admin access to acme/web.",
  };
  const PULL: typeof PLACE = {
    ...PLACE,
    id: "repo:1001",
    name: "acme/web",
    kind: "project",
    thread: "#42",
    threadTitle: "Retry failed payments",
    message: "issuecomment-1",
  };

  function outsideMessage(
    external: Partial<NonNullable<ChatMessageModel["externalMessage"]>>,
  ): ChatMessageModel {
    return {
      ...plainUserMessage("New words"),
      structuredContent: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "New words" }] },
        ],
      },
      externalMessage: {
        sender: SLACK_PRIYA,
        replyable: true,
        late: false,
        place: PLACE,
        ...external,
      },
    };
  }

  /** The line beside the service's mark. */
  function headLine(message: ChatMessageModel): string | undefined {
    render(<UserMessageBody actions={null} message={message} />);
    return screen.getByRole("img", { name: /^(Slack|GitHub)$/ })
      .nextElementSibling?.textContent;
  }

  it("shows Slack details without the writer's account id", async () => {
    const user = userEvent.setup();
    const sender = {
      ...SLACK_PRIYA,
      detail: "In this Slack workspace, not a guest.",
      accountId: "slack-user-123",
    };
    expect(headLine(outsideMessage({ sender }))).toBe("Priya Shah · #eng");
    expect(screen.queryByText(sender.detail)).toBeNull();

    await user.click(screen.getByRole("button", { name: sender.displayName }));

    const detail = await screen.findByRole("dialog", {
      name: sender.displayName,
    });
    expect(detail.textContent).toBe(sender.detail);
    expect(document.body.textContent).not.toContain(sender.accountId);
  });

  it("opens GitHub details by keyboard on an edited message", async () => {
    const user = userEvent.setup();
    headLine(
      outsideMessage({
        sender: GITHUB_PRIYA,
        place: PULL,
        note: { kind: "edited" },
      }),
    );
    const name = screen.getByRole("button", { name: GITHUB_PRIYA.displayName });
    name.focus();
    await user.keyboard("{Enter}");
    expect((await screen.findByRole("dialog")).textContent).toBe(
      GITHUB_PRIYA.detail,
    );
  });

  it("leaves the name as text when the service gave no detail", () => {
    expect(headLine(outsideMessage({}))).toBe("Priya Shah · #eng");
    expect(
      screen.queryByRole("button", { name: SLACK_PRIYA.displayName }),
    ).toBeNull();
  });

  it.each([
    {
      where: "an issue of a team, by its key",
      external: {
        place: { ...PLACE, name: "Engineering", threadKey: "ENG-42" },
      },
      line: "Priya Shah · ENG-42",
    },
    {
      where: "a direct message",
      external: {
        place: { ...PLACE, kind: "direct" as const, name: "Priya Shah" },
      },
      line: "Priya Shah · direct message",
    },
    {
      where: "a GitHub writer without write access",
      external: {
        sender: {
          displayName: "dan-kim",
          provider: "github",
          detail: "No write access to acme/web.",
        },
        place: PULL,
      },
      line: "dan-kim · acme/web #42",
    },
    {
      where: "a place the service gave no name",
      external: { place: { ...PLACE, name: "" } },
      line: "Priya Shah",
    },
    {
      where: "no place at all",
      external: { place: undefined },
      line: "Priya Shah",
    },
    {
      where: "the channel alone for a thread with a title",
      external: {
        place: { ...PLACE, thread: "thread-1", threadTitle: "Exports" },
      },
      line: "Priya Shah · #eng",
    },
  ])("names the writer and $where", ({ external, line }) => {
    expect(headLine(outsideMessage(external))).toBe(line);
  });

  it.each([
    {
      on: "merge request",
      thread: "!42",
      detail: undefined,
      line: "acme/web !42",
    },
    {
      on: "issue, by a writer GitLab says more about",
      thread: "#7",
      detail: "Guest",
      line: "acme/web #7",
    },
  ])("adds the number of a GitLab $on", ({ thread, detail, line }) => {
    const message = outsideMessage({
      sender: { displayName: "Sam Rivera", provider: "gitlab", detail },
      place: { ...PLACE, kind: "project", name: "acme/web", thread },
    });
    render(<UserMessageBody actions={null} message={message} />);

    expect(
      screen.getByRole("img", { name: "GitLab" }).nextElementSibling
        ?.textContent,
    ).toBe(`Sam Rivera · ${line}`);
  });

  it("adds no number for a thread in Slack", () => {
    expect(
      headLine(outsideMessage({ place: { ...PLACE, thread: "1718.42" } })),
    ).toBe("Priya Shah · #eng");
  });

  it.each([
    {
      external: {
        place: { ...PLACE, kind: "direct" as const, name: "Priya Shah" },
      },
      line: "Priya Shah · private chat",
    },
    {
      external: {
        place: { ...PLACE, kind: "group" as const, name: "Launch team" },
        note: { kind: "level" as const, level: "everything" as const },
      },
      line: "Priya Shah set Launch team to All messages",
    },
    {
      external: {
        place: {
          ...PLACE,
          kind: "group" as const,
          name: "Support",
          thread: "7",
          threadTitle: "Exports",
        },
      },
      line: "Priya Shah · Support › Exports",
    },
    {
      external: {
        place: {
          ...PLACE,
          kind: "group" as const,
          name: "Support",
          thread: "7",
          threadTitle: null,
        },
      },
      line: "Priya Shah · Support",
    },
    {
      external: {
        place: { ...PLACE, kind: "direct" as const, name: "Priya Shah" },
        note: { kind: "edited" as const },
      },
      line: "Priya Shah edited a message in a private chat",
    },
    {
      external: {
        place: { ...PLACE, kind: "direct" as const, name: "Priya Shah" },
        note: { kind: "deleted" as const },
      },
      line: "Priya Shah deleted a message in a private chat",
    },
    {
      external: {
        place: { ...PLACE, kind: "group" as const, name: "Launch team" },
        note: { kind: "edited" as const },
      },
      line: "Priya Shah edited a message in Launch team",
    },
    {
      external: {
        place: {
          ...PLACE,
          kind: "group" as const,
          name: "Support",
          thread: "7",
          threadTitle: "Exports",
        },
        note: { kind: "edited" as const },
      },
      line: "Priya Shah edited a message in Support › Exports",
    },
    {
      external: {
        place: {
          ...PLACE,
          kind: "group" as const,
          name: "Support",
          thread: "7",
          threadTitle: "Exports",
        },
        note: { kind: "level" as const, level: "everything" as const },
      },
      line: "Priya Shah set “Exports” in Support to All messages",
    },
  ])("says in Telegram's words $line", ({ external, line }) => {
    render(
      <UserMessageBody
        actions={null}
        message={outsideMessage({
          ...external,
          sender: { displayName: "Priya Shah", provider: "telegram" },
        })}
      />,
    );

    expect(
      screen.getByRole("img", { name: "Telegram" }).nextElementSibling
        ?.textContent,
    ).toBe(line);
  });

  const FROM = new Date(2026, 5, 10, 9, 0).getTime();
  const TO = new Date(2026, 5, 10, 9, 45).getTime();

  it.each<{
    readonly note: NonNullable<
      NonNullable<ChatMessageModel["externalMessage"]>["note"]
    >;
    readonly line: string;
    readonly words: boolean;
    /** Set where the place is not `#eng`. */
    readonly place?: typeof PLACE;
    /** Set where the writer is not in Slack. */
    readonly sender?: typeof GITHUB_PRIYA;
  }>([
    {
      note: { kind: "paused", from: FROM, to: TO },
      line: `Slack paused messages from ${courierClockLabel(FROM)} to ${courierClockLabel(TO)}. Mentions in between may be missing.`,
      words: false,
    },
    {
      note: { kind: "missed", from: FROM, to: TO },
      line: `I lost Slack from ${courierClockLabel(FROM)} to ${courierClockLabel(TO)}. I’m answering what I missed now.`,
      words: false,
    },
    {
      note: { kind: "edited" },
      line: "Priya Shah edited a message in #eng",
      words: true,
    },
    {
      note: { kind: "deleted" },
      line: "Priya Shah deleted a message in #eng",
      words: false,
    },
    {
      note: { kind: "reaction", emoji: "👍", removed: false },
      line: "Priya Shah reacted 👍 to the bot’s post in #eng",
      words: false,
    },
    {
      note: { kind: "reaction", emoji: "👍", removed: true },
      line: "Priya Shah removed 👍 from the bot’s post in #eng",
      words: false,
    },
    {
      note: { kind: "press", label: "Ship it" },
      line: "Priya Shah pressed “Ship it” in #eng",
      words: false,
    },
    {
      note: { kind: "press", label: "" },
      line: "Priya Shah pressed a button in #eng",
      words: false,
    },
    {
      note: { kind: "added" },
      line: "Priya Shah added the bot to #eng",
      words: false,
    },
    {
      note: { kind: "removed" },
      line: "Priya Shah removed the bot from #eng",
      words: false,
    },
    {
      note: { kind: "stopped" },
      line: "Priya Shah stopped the thread in #eng",
      words: false,
    },
    {
      note: { kind: "level", level: "everything" },
      line: "Priya Shah set #eng to Everything",
      words: false,
    },
    {
      note: { kind: "level", level: null },
      line: "Priya Shah set #eng back to the default",
      words: false,
    },
    {
      note: { kind: "given_back", level: null },
      line: "#eng is the bot’s again",
      words: false,
    },
    {
      note: { kind: "told" },
      line: "New words",
      words: false,
    },
    {
      note: { kind: "edited" },
      place: { ...PLACE, name: "", kind: "private" },
      line: "Priya Shah edited a message in a private channel",
      words: true,
    },
    {
      note: { kind: "added" },
      place: { ...PLACE, name: "", kind: "private" },
      line: "Priya Shah added the bot to a private channel",
      words: false,
    },
    {
      note: { kind: "level", level: "everything" },
      place: { ...PLACE, name: "", kind: "group" },
      line: "Priya Shah set a group message to Everything",
      words: false,
    },
    {
      note: { kind: "given_back", level: null },
      place: { ...PLACE, name: "", kind: "private" },
      line: "A private channel is the bot’s again",
      words: false,
    },
    {
      note: { kind: "given_back", level: null },
      place: { ...PLACE, name: "ops team" },
      line: "ops team is the bot’s again",
      words: false,
    },
    {
      note: { kind: "level", level: "everything" },
      place: { ...PLACE, thread: "thread-1", threadTitle: null },
      line: "Priya Shah set a thread in #eng to Everything",
      words: false,
    },
    {
      note: { kind: "edited" },
      sender: GITHUB_PRIYA,
      place: PULL,
      line: "Priya Shah edited a message in acme/web #42",
      words: true,
    },
    {
      note: { kind: "level", level: "replies" },
      sender: GITHUB_PRIYA,
      place: PULL,
      line: "Priya Shah set “Retry failed payments” in acme/web #42 to People’s replies",
      words: false,
    },
    {
      note: { kind: "level", level: "replies" },
      sender: GITHUB_PRIYA,
      place: { ...PULL, threadTitle: null },
      line: "Priya Shah set acme/web #42 to People’s replies",
      words: false,
    },
    {
      note: { kind: "given_back", level: null },
      sender: GITHUB_PRIYA,
      place: { ...PULL, threadTitle: null },
      line: "acme/web #42 is the bot’s again",
      words: false,
    },
    {
      note: { kind: "edited" },
      place: { ...PLACE, kind: "direct", name: "Priya Shah" },
      line: "Priya Shah edited a direct message",
      words: true,
    },
    {
      note: { kind: "edited" },
      place: { ...PLACE, thread: "thread-1", threadTitle: "Exports" },
      line: "Priya Shah edited a message in #eng",
      words: true,
    },
  ])("says $line", ({ note, place, sender, line, words }) => {
    expect(
      headLine(
        outsideMessage({
          note,
          place: place ?? PLACE,
          sender: sender ?? SLACK_PRIYA,
        }),
      ),
    ).toBe(line);
    const head = screen.getByRole("img", {
      name: /^(Slack|GitHub)$/,
    }).nextElementSibling;
    expect(
      screen
        .queryAllByText("New words")
        .some((found) => head?.contains(found) !== true),
    ).toBe(words);
  });

  const ISSUE_THREAD: typeof PLACE = {
    ...PLACE,
    name: "KAN project",
    kind: "project",
    thread: "10042",
    threadTitle: "KAN-12 Checkout is down",
    threadReference: "KAN-12",
  };

  it.each<{
    readonly note: NonNullable<
      NonNullable<ChatMessageModel["externalMessage"]>["note"]
    >;
    readonly line: string;
  }>([
    {
      note: { kind: "edited" },
      line: "Priya Shah edited a message in KAN-12",
    },
    {
      note: { kind: "deleted" },
      line: "Priya Shah deleted a message in KAN-12",
    },
    {
      note: { kind: "reaction", emoji: "👍", removed: false },
      line: "Priya Shah reacted 👍 to the bot’s post in KAN-12",
    },
    {
      note: { kind: "press", label: "Ship it" },
      line: "Priya Shah pressed “Ship it” in KAN-12",
    },
    {
      note: { kind: "stopped" },
      line: "Priya Shah stopped the thread in KAN-12",
    },
    {
      note: { kind: "level", level: "everything" },
      line: "Priya Shah set “KAN-12 Checkout is down” in KAN project to Everything",
    },
  ])("names the thread's short name: $line", ({ note, line }) => {
    expect(headLine(outsideMessage({ note, place: ISSUE_THREAD }))).toBe(line);
  });

  describe("a connection's note, in the bot's own voice", () => {
    const ENDED = { kind: "events_ended", at: FROM } as const;
    const CHANGED = { kind: "account_changed" } as const;

    function connectionNote(
      note: NonNullable<
        NonNullable<ChatMessageModel["externalMessage"]>["note"]
      >,
      displayName: string | null,
    ): ChatMessageModel {
      return outsideMessage({
        sender: { displayName, provider: "pagerduty" },
        place: undefined,
        note,
      });
    }

    it.each([
      {
        of: "access that ended",
        note: { ...ENDED, reason: "access_ended" as const },
        by: null,
        sentence:
          "I can’t see new incidents until someone reconnects PagerDuty.",
      },
      {
        of: "a webhook switched off",
        note: { ...ENDED, reason: "webhook_off" as const },
        by: null,
        sentence:
          "Someone switched off Traycer’s webhook in PagerDuty, so I can’t see new incidents.",
      },
      {
        of: "a webhook deleted",
        note: { ...ENDED, reason: "webhook_deleted" as const },
        by: null,
        sentence:
          "Someone deleted Traycer’s webhook in PagerDuty, so I can’t see new incidents.",
      },
      {
        of: "a disconnect by a known person",
        note: { ...ENDED, reason: "disconnected" as const },
        by: "Dana Reed",
        sentence:
          "Dana Reed disconnected PagerDuty, so I can’t see new incidents.",
      },
      {
        of: "a disconnect by nobody known",
        note: { ...ENDED, reason: "disconnected" as const },
        by: null,
        sentence:
          "Someone disconnected PagerDuty, so I can’t see new incidents.",
      },
      {
        of: "another account",
        note: { ...CHANGED, from: "Acme", to: "Globex" },
        by: null,
        sentence: "PagerDuty is now connected to Globex. I was watching Acme.",
      },
      {
        of: "an account the service did not name",
        note: { ...CHANGED, from: "Acme", to: "" },
        by: null,
        sentence:
          "PagerDuty is now connected to another account. I was watching Acme.",
      },
      {
        of: "a change from an account without a name",
        note: { ...CHANGED, from: "", to: "Globex" },
        by: null,
        sentence: "PagerDuty is now connected to Globex.",
      },
    ])("tells of $of", ({ note, by, sentence }) => {
      render(
        <UserMessageBody actions={null} message={connectionNote(note, by)} />,
      );

      expect(screen.getByText(sentence)).toBeTruthy();
      expect(screen.queryByText("New words")).toBeNull();
      expect(screen.queryByRole("img")).toBeNull();
      expect(screen.queryByTestId("connector-ended")).toBeNull();
    });

    it.each([
      { look: "the bot's conversation", bubbles: true },
      { look: "the Detailed view", bubbles: false },
    ])("stands in a bubble only in $look: $bubbles", ({ bubbles }) => {
      render(
        <Conversation bubbles={bubbles}>
          <UserMessageBody
            actions={null}
            message={connectionNote({ ...ENDED, reason: "access_ended" }, null)}
          />
        </Conversation>,
      );

      const sentence = screen.getByText(/until someone reconnects PagerDuty/);
      expect(sentence.closest("[data-courier-bubble]") !== null).toBe(bubbles);
    });
  });
});

describe("<ChatMessage /> delivery status in the sender overline", () => {
  afterEach(() => {
    cleanup();
  });

  const prompt = plainUserMessage("Fix the copy button");

  it("pending: the overline reads 'Sending' in place of the time", () => {
    renderUserRow(prompt, deliveryUserActions("pending"));
    screen.getByText("You - Sending");
    expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
  });

  it("preparing: the overline reads 'Setting up' in place of the time", () => {
    renderUserRow(prompt, deliveryUserActions("preparing"));
    screen.getByText("You - Setting up");
    expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
  });

  it("a local copy the host has also accepted shows its status once", () => {
    renderUserRow(
      { ...prompt, statusLabel: "Sending" },
      deliveryUserActions("pending"),
    );
    screen.getByText("You - Sending");
    // The one other "Sending" is the row's hidden announcement, not a footer.
    expect(screen.getAllByText("Sending")).toEqual([
      screen.getByRole("status"),
    ]);
  });

  it("announces a change of status from the same live region", () => {
    const { rerender } = render(
      <ChatMessage
        message={prompt}
        actions={deliveryUserActions("pending")}
        backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("Sending");

    rerender(
      <ChatMessage
        message={prompt}
        actions={deliveryUserActions("preparing")}
        backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );
    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toBe("Setting up");
  });

  it("a started row shows its time and no status", () => {
    renderUserRow(
      prompt,
      displayUserActions({
        onEdit: () => undefined,
        onDeleteRequest: () => undefined,
      }),
    );
    screen.getByText("You");
    expect(screen.getAllByTestId("chat-message-timestamp")).toHaveLength(1);
  });

  it("a delivering row hides Edit/Delete but keeps Copy available", () => {
    renderUserRow(prompt, deliveryUserActions("pending"));
    expect(screen.queryByLabelText("Edit message")).toBeNull();
    expect(screen.queryByLabelText("Delete message")).toBeNull();
    screen.getByLabelText("Copy message");
  });

  it("Edit and Delete return once the row has started", () => {
    renderUserRow(
      prompt,
      displayUserActions({
        onEdit: () => undefined,
        onDeleteRequest: () => undefined,
      }),
    );
    screen.getByLabelText("Edit message");
    screen.getByLabelText("Delete message");
    screen.getByLabelText("Copy message");
  });
});

describe("<ChatMessage /> delivery status beside the worktree setup card", () => {
  afterEach(() => {
    cleanup();
  });

  const openingPrompt = plainUserMessage("Fix the copy button");

  function setupCardRow(state: SetupWorkspaceState): ChatMessageModel {
    return {
      ...plainUserMessage(""),
      id: "setup-card:owner-1:0:1500",
      role: "system",
      segments: [
        {
          id: "setup-card:owner-1:0:1500:card",
          kind: "setup-card",
          model: {
            aggregate: {
              epicId: "epic-1",
              ownerId: "owner-1",
              ownerKind: "chat",
              state,
            },
            workspaces: [],
            createdAt: 1500,
            isActive: true,
          },
          viewTabId: "tab-1",
          anchorMessageId: null,
          isGenesisPin: true,
        },
      ],
      senderLabel: null,
    };
  }

  function workingRow(): ChatMessageModel {
    return {
      ...plainUserMessage(""),
      id: "working-row",
      role: "assistant",
      runState: "running",
      senderLabel: null,
    };
  }

  function renderOpeningPrompt(
    phase: ChatMessageDeliveryPhase,
    transcript: ReadonlyArray<ChatMessageModel>,
  ): void {
    renderUserRow(
      openingPrompt,
      deliveringUserMessageActionsFor(
        phase,
        transcriptShowsSetupCard(transcript),
        transcriptShowsWorkingRow(transcript),
      ),
    );
  }

  it("preparing with the setup card showing: no 'Setting up' status, Copy only", () => {
    renderOpeningPrompt("preparing", [
      setupCardRow("setting-up"),
      openingPrompt,
    ]);
    screen.getByText("You");
    expect(screen.queryByText(/Setting up/)).toBeNull();
    expect(screen.queryByLabelText("Edit message")).toBeNull();
    expect(screen.queryByLabelText("Delete message")).toBeNull();
    screen.getByLabelText("Copy message");
  });

  it("pending with the setup card showing: still reads 'Sending'", () => {
    renderOpeningPrompt("pending", [setupCardRow("setting-up"), openingPrompt]);
    screen.getByText("You - Sending");
  });

  // A ready card no longer spins. The pre-turn "Working…" row shows the wait
  // from then on (`useRenderedMessages`'s setup gating), so this row still adds
  // no status of its own.
  it("preparing beside a ready setup card: still no 'Setting up' status", () => {
    renderOpeningPrompt("preparing", [setupCardRow("ready"), openingPrompt]);
    expect(screen.queryByText(/Setting up/)).toBeNull();
  });

  it("preparing with no setup card: keeps its 'Setting up' status", () => {
    renderOpeningPrompt("preparing", [openingPrompt]);
    screen.getByText("You - Setting up");
  });

  // No card at all, only the send's own pre-turn "Working…" row under the
  // prompt: that row already shows the wait.
  it("preparing with the working row showing: no 'Setting up' status, Copy only", () => {
    renderOpeningPrompt("preparing", [openingPrompt, workingRow()]);
    expect(screen.queryByText(/Setting up/)).toBeNull();
    expect(screen.queryByLabelText("Edit message")).toBeNull();
    screen.getByLabelText("Copy message");
  });

  it("pending with the working row showing: still reads 'Sending'", () => {
    renderOpeningPrompt("pending", [openingPrompt, workingRow()]);
    screen.getByText("You - Sending");
  });
});

describe("<ChatMessage /> sender overline timestamp", () => {
  const EMPTY_BACKGROUND_TOOL_BLOCK_IDS: ReadonlySet<string> = new Set();

  afterEach(() => {
    cleanup();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  it("renders exactly one timestamp on a sent YOU row", () => {
    render(
      <ChatMessage
        message={plainUserMessage("Status?")}
        actions={null}
        backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );

    screen.getByText("You");
    expect(screen.getAllByTestId("chat-message-timestamp")).toHaveLength(1);
  });

  it("renders one external sender and timestamp without a generic local overline", () => {
    renderUserRow(
      {
        ...plainUserMessage("Message from Slack"),
        externalMessage: {
          sender: { displayName: "Ada Lovelace", provider: "slack" },
          replyable: true,
          late: false,
        },
      },
      null,
    );

    expect(screen.getAllByText("Ada Lovelace")).toHaveLength(1);
    expect(screen.getAllByRole("img", { name: "Slack" })).toHaveLength(1);
    expect(screen.getAllByTestId("chat-message-timestamp")).toHaveLength(1);
    expect(screen.queryByText("You")).toBeNull();
  });

  it("stamps an external row with the vendor time, not its admission time", () => {
    const occurredAt = Date.now() - 26 * 60 * 60_000;
    const createdAt = Date.now() - 5 * 60_000;
    renderUserRow(
      {
        ...plainUserMessage("Message from Slack"),
        createdAt,
        externalMessage: {
          sender: { displayName: "Ada Lovelace", provider: "slack" },
          replyable: true,
          late: true,
          occurredAt,
        },
      },
      null,
    );

    const now = Date.now();
    const expected = formatMessageTime(occurredAt, now);
    const admission = formatMessageTime(createdAt, now);
    expect(expected).not.toBe(admission);
    expect(screen.getByTestId("chat-message-timestamp").textContent).toBe(
      expected,
    );
    expect(
      screen.getByTestId("chat-message-timestamp").getAttribute("datetime"),
    ).toBe(new Date(occurredAt).toISOString());
  });

  // Paired with the test above: same fixture, only `statusLabel` flipped to
  // "Sending" - the label the local copy of an unstored send carries. It has
  // not reached the model yet, so it leads with the status instead of a send
  // time it does not have.
  it("renders no timestamp on a local (Sending) YOU row", () => {
    render(
      <ChatMessage
        message={{ ...plainUserMessage("Status?"), statusLabel: "Sending" }}
        actions={null}
        backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );

    screen.getByText("You - Sending");
    expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
  });

  // Same `sentAt`-over-`createdAt` contract as the agent-sender received
  // card, on the plain "YOU" overline: `chat-message.tsx` reads
  // `message.sentAt ?? message.createdAt`, so a nested steer row (whose
  // `createdAt` is re-anchored to its turn's start) still stamps the moment
  // it was actually sent.
  it("stamps the overline with sentAt, not createdAt, when the two diverge", () => {
    const sentAt = Date.now() - 5 * 60_000;
    const createdAt = Date.now() - 20 * 60_000;
    render(
      <ChatMessage
        message={{ ...plainUserMessage("Status?"), createdAt, sentAt }}
        actions={null}
        backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );

    const now = Date.now();
    const expected = formatMessageTime(sentAt, now);
    const wrongIfUsingCreatedAt = formatMessageTime(createdAt, now);
    expect(expected).not.toBe(wrongIfUsingCreatedAt);
    expect(screen.getByTestId("chat-message-timestamp").textContent).toBe(
      expected,
    );
  });

  it("shows the unabridged timestamp on hover, restoring the weekday/year/seconds the row label drops", async () => {
    const user = userEvent.setup();
    const sentAt = new Date(2026, 3, 23, 15, 45, 12).getTime();
    render(
      <ChatMessage
        message={{ ...plainUserMessage("Status?"), createdAt: sentAt }}
        actions={null}
        backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );

    const stamp = screen.getByTestId("chat-message-timestamp");
    await user.hover(stamp);

    const expected = formatFullTimestamp(sentAt);
    await waitFor(() => {
      expect(screen.getAllByText(expected).length).toBeGreaterThan(0);
    });
  });

  // Paired with "renders exactly one timestamp on a sent YOU row" above: same
  // fixture, `createdAt` flipped to an instant `Date` itself rejects.
  // `ChatMessageTimestamp` renders nothing rather than crash the row on
  // `toISOString()`, which throws instead of producing "Invalid Date".
  //
  // Both input classes are covered because they fail differently on the way
  // in: `NaN` is never a time, while 8.64e15 + 1 is a perfectly finite number
  // that a `Date` still cannot represent - so a guard written as
  // `Number.isFinite` would let the second one through to the throw.
  it.each([
    ["NaN", Number.NaN],
    ["one millisecond past the maximum representable instant", 8.64e15 + 1],
  ])(
    "renders no timestamp element, and no orphaned separator, for %s",
    (_label, createdAt) => {
      render(
        <ChatMessage
          message={{ ...plainUserMessage("Status?"), createdAt }}
          actions={null}
          backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
          nextStepActions={null}
        />,
      );

      expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
      // The separator is drawn by `chat-message.tsx`, NOT by the stamp, so a
      // component that renders `null` leaves the dot stranded unless the call
      // site drops it too. Asserting only the label's own text would miss
      // that - it lives in a sibling span - so read the whole overline: it
      // must be "You", never "You · ".
      const overline = screen.getByText("You").parentElement;
      expect(overline?.textContent).toBe("You");
    },
  );

  // Layout > Chat > Timestamps: the stamp and the " · " that
  // joins it to the sender label are one region, and hiding it must not
  // strand the separator any more than an unrepresentable instant does above.
  it("renders the stamp and its ' · ' separator when Timestamps is shown, neither when hidden", () => {
    render(
      <ChatMessage
        message={plainUserMessage("Status?")}
        actions={null}
        backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );
    expect(screen.getByTestId("chat-message-timestamp")).not.toBeNull();
    expect(screen.getByText("You").parentElement?.textContent).toContain(" · ");
    cleanup();

    useLayoutStore.getState().setRegionValues("timestamps", {
      shown: "hidden",
    });
    render(
      <ChatMessage
        message={plainUserMessage("Status?")}
        actions={null}
        backgroundToolBlockIds={EMPTY_BACKGROUND_TOOL_BLOCK_IDS}
        nextStepActions={null}
      />,
    );

    expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
    expect(screen.getByText("You").parentElement?.textContent).toBe("You");
  });
});

describe("<UserMessageBody /> inline edit, a file dropped from the desktop", () => {
  const REPORT_PATH = "/Users/me/report.pdf";

  afterEach(() => {
    cleanup();
    reportableErrorToastMock.mockClear();
  });

  function pdfFile(): File {
    return new File(["report"], "report.pdf", { type: "application/pdf" });
  }

  it("on another machine shows the inline-edit toast and types no path", async () => {
    localHost.id = "host-elsewhere";
    fileDropMocks.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
    render(<InlineEditAttachmentHarness onSubmit={() => undefined} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });

    fireEvent.drop(editor, {
      dataTransfer: dataTransferWithFiles([pdfFile()]),
    });

    await waitFor(() => {
      expect(reportableErrorToastMock).toHaveBeenCalledTimes(1);
    });
    expect(reportableErrorToastMock).toHaveBeenCalledWith(
      "Couldn't attach report.pdf.",
      {
        description:
          "Files can't be added while editing. Send them in a new message.",
      },
      expect.objectContaining({ source: "Composer" }),
    );
    expect(editor.textContent).not.toContain(REPORT_PATH);
  });

  it("on this machine types the path and shows no toast", async () => {
    localHost.id = TAB_HOST_ID;
    fileDropMocks.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
    render(<InlineEditAttachmentHarness onSubmit={() => undefined} />);
    const editor = await screen.findByRole("textbox", { name: "Edit message" });

    fireEvent.drop(editor, {
      dataTransfer: dataTransferWithFiles([pdfFile()]),
    });

    await waitFor(() => {
      expect(editor.textContent).toContain(REPORT_PATH);
    });
    expect(reportableErrorToastMock).not.toHaveBeenCalled();
  });
});

describe("<UserMessageBody /> in a bot's conversation, with the Detailed view off", () => {
  beforeEach(() => {
    openEpicHandleMocks.handle = {
      store: createStore(() => ({
        chats: { byId: {}, allIds: [] },
      })),
    };
  });

  afterEach(() => {
    cleanup();
    openEpicHandleMocks.handle = null;
  });

  /** The only action beside Reply is a Copy button: no More menu, no Edit. */
  function expectCopyTextButtonOnly(): void {
    screen.getByRole("button", { name: "Copy text" });
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete message" })).toBeNull();
  }

  it("offers Reply, then Edit, then Copy text, and no Delete, on a message that can be changed", () => {
    render(
      <Conversation bubbles>
        <UserMessageBody
          actions={displayUserActions({
            onEdit: () => undefined,
            onDeleteRequest: () => undefined,
          })}
          message={plainUserMessage("Investigate this failure.")}
        />
      </Conversation>,
    );

    expect(
      screen.queryByRole("button", { name: "Message actions" }),
    ).toBeNull();
    const reply = screen.getByRole("button", { name: "Reply" });
    const edit = screen.getByRole("button", { name: "Edit" });
    const copy = screen.getByRole("button", { name: "Copy text" });
    expect(reply.compareDocumentPosition(edit)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(edit.compareDocumentPosition(copy)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete message" })).toBeNull();
  });

  describe("its time in the bubble", () => {
    it("is a <time> naming the instant, read after the message text", () => {
      render(
        <Stamped
          bubbles
          hidden={false}
          message={plainUserMessage("Investigate this failure.")}
        />,
      );

      const stamp = screen.getByTestId("courier-bubble-stamp");
      const time = within(stamp).getByText(
        courierBubbleTimeLabel(SENT_AT, Date.now()),
      );
      expect(time.tagName).toBe("TIME");
      expect(time.getAttribute("datetime")).toBe(
        new Date(SENT_AT).toISOString(),
      );
      const text = screen.getByText("Investigate this failure.");
      expect(
        text.compareDocumentPosition(stamp) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("is the one time an external message shows in a bot's conversation, while the Detailed view keeps it in the header", () => {
      const external: ChatMessageModel = {
        ...plainUserMessage("Message from Slack"),
        externalMessage: {
          sender: { displayName: "Ada Lovelace", provider: "slack" },
          replyable: true,
          late: true,
          occurredAt: SENT_AT,
        },
      };
      const { rerender } = render(
        <Stamped bubbles hidden={false} message={external} />,
      );

      expect(screen.queryByTestId("chat-message-timestamp")).toBeNull();
      expect(document.querySelectorAll("time")).toHaveLength(1);
      expect(
        within(screen.getByTestId("courier-bubble-stamp")).getByText(
          courierBubbleTimeLabel(SENT_AT, Date.now()),
        ).tagName,
      ).toBe("TIME");

      rerender(<Stamped bubbles={false} hidden={false} message={external} />);
      expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
      expect(
        screen.getByTestId("chat-message-timestamp").getAttribute("datetime"),
      ).toBe(new Date(SENT_AT).toISOString());
    });

    it("is drawn in no stamp in the Detailed view", () => {
      render(
        <Stamped
          bubbles={false}
          hidden={false}
          message={plainUserMessage("Investigate this failure.")}
        />,
      );

      expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
    });
  });

  it("copies the person's text from the Copy text button, and the status reads Copied once the write lands", async () => {
    const clipboard = installRichClipboardMock();
    try {
      render(
        <Conversation bubbles>
          <UserMessageBody
            actions={null}
            message={plainUserMessage("Investigate this failure.")}
          />
        </Conversation>,
      );

      expect(screen.getByRole("status").textContent).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
      await waitFor(() => {
        expect(screen.getByRole("status").textContent).toBe("Copied");
      });
      expect(clipboard.write).toHaveBeenCalledTimes(1);
      expect(await clipboard.payloads[0]?.["text/plain"]?.text()).toBe(
        "Investigate this failure.",
      );
    } finally {
      clipboard.restore();
    }
  });

  it("draws no Copy for a message with nothing to copy", () => {
    // Attachments only, with no text and no structured content: its copy
    // text is empty. (A structured image is copied under its chip's label.)
    render(
      <Conversation bubbles>
        <UserMessageBody
          actions={displayUserActions({
            onEdit: () => undefined,
            onDeleteRequest: () => undefined,
          })}
          message={{
            ...plainUserMessage(""),
            structuredContent: null,
            attachments: [imageAttachment("screenshot.png")],
          }}
        />
      </Conversation>,
    );

    screen.getByRole("button", { name: "Reply" });
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });

  it("offers a message the host has not accepted yet no Edit or Delete", () => {
    render(
      <Conversation bubbles>
        <UserMessageBody
          actions={displayUserActions({
            onEdit: () => undefined,
            onDeleteRequest: () => undefined,
          })}
          message={{
            ...plainUserMessage("Investigate this failure."),
            statusLabel: "Sending",
          }}
        />
      </Conversation>,
    );

    expect(visibleStatusTexts()).toEqual([]);
    expect(sendingBar()).not.toBeNull();
    expectCopyTextButtonOnly();
  });

  // The label a local send carries is whatever the transcript's producer gives
  // it, so the row comes from `useRenderedMessages`, not from a literal here.
  it("draws the product's own unaccepted local send with the bar and no status, fainter, with Copy only", () => {
    const send = unacceptedLocalSend({
      messageId: "message-sending",
      text: "Investigate this failure.",
      timestamp: 1,
    });

    render(
      <Conversation bubbles>
        <UserMessageBody actions={null} message={send} />
      </Conversation>,
    );

    expect(visibleStatusTexts()).toEqual([]);
    // The message is drawn fainter, the bar over the bubble is not part of it.
    const faded = document.querySelector(".opacity-55");
    expect(faded?.contains(screen.getByText("Investigate this failure."))).toBe(
      true,
    );
    const bar = sendingBar();
    expect(bar).not.toBeNull();
    expect(faded?.contains(bar)).toBe(false);
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expectCopyTextButtonOnly();
  });

  it("draws a stored message the host is setting up with the bar and no status, not fainter, and keeps Reply", () => {
    render(
      <Conversation bubbles>
        <UserMessageBody
          actions={deliveryUserActions("preparing")}
          message={plainUserMessage("Investigate this failure.")}
        />
      </Conversation>,
    );

    expect(visibleStatusTexts()).toEqual([]);
    expect(sendingBar()).not.toBeNull();
    expect(document.querySelector(".opacity-55")).toBeNull();
    screen.getByRole("button", { name: "Reply" });
  });

  it("draws a stored message the host has not started with the bar and no status, not fainter, and keeps Reply", () => {
    render(
      <Conversation bubbles>
        <UserMessageBody
          actions={deliveryUserActions("pending")}
          message={plainUserMessage("Investigate this failure.")}
        />
      </Conversation>,
    );

    expect(visibleStatusTexts()).toEqual([]);
    expect(sendingBar()).not.toBeNull();
    expect(document.querySelector(".opacity-55")).toBeNull();
    screen.getByRole("button", { name: "Reply" });
  });

  it("draws a send the host has acknowledged with the bar and no status, not fainter, and Copy only", () => {
    const send = acceptedLocalSend({
      messageId: "message-sent",
      text: "Investigate this failure.",
      timestamp: 1,
    });

    render(
      <Conversation bubbles>
        <UserMessageBody actions={null} message={send} />
      </Conversation>,
    );

    expect(visibleStatusTexts()).toEqual([]);
    expect(sendingBar()).not.toBeNull();
    expect(document.querySelector(".opacity-55")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expectCopyTextButtonOnly();
  });

  it("names the bot as the bot in the live region when the conversation has no scope", () => {
    const send = acceptedLocalSend({
      messageId: "message-sent",
      text: "Investigate this failure.",
      timestamp: 1,
    });

    const view = render(
      <CourierSkinContext value>
        <ChatMessage
          message={send}
          actions={null}
          backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
          nextStepActions={null}
        />
      </CourierSkinContext>,
    );

    expect(
      view.container.querySelector('.group\\/message > [role="status"]')
        ?.textContent,
    ).toBe("Sent · waiting for the bot");
    expect(visibleStatusTexts()).toEqual([]);
  });

  it("draws a Setting up delivery phase and a pending one the same: the bar, and no status on the bubble", () => {
    const view = render(
      <Conversation bubbles>
        <UserMessageBody
          actions={deliveryUserActions("preparing")}
          message={plainUserMessage("Investigate this failure.")}
        />
      </Conversation>,
    );
    expect(visibleStatusTexts()).toEqual([]);
    expect(sendingBar()).not.toBeNull();

    view.rerender(
      <Conversation bubbles>
        <UserMessageBody
          actions={deliveryUserActions("pending")}
          message={plainUserMessage("Investigate this failure.")}
        />
      </Conversation>,
    );
    expect(visibleStatusTexts()).toEqual([]);
    expect(sendingBar()).not.toBeNull();
  });

  it("keeps Sending in a chat drawn without bubbles, for a send the host has acknowledged and for a pending phase", () => {
    const send = acceptedLocalSend({
      messageId: "message-sent",
      text: "Investigate this failure.",
      timestamp: 1,
    });
    const view = render(
      <Conversation bubbles={false}>
        <ChatMessage
          message={send}
          actions={null}
          backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
          nextStepActions={null}
        />
      </Conversation>,
    );
    screen.getByText("You - Sending");
    expect(screen.queryByText(/waiting for/u)).toBeNull();

    view.rerender(
      <Conversation bubbles={false}>
        <ChatMessage
          message={plainUserMessage("Investigate this failure.")}
          actions={deliveryUserActions("pending")}
          backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
          nextStepActions={null}
        />
      </Conversation>,
    );
    screen.getByText("You - Sending");
    expect(screen.queryByText(/waiting for/u)).toBeNull();
  });

  it("announces a send's status once per change from the one live region: Sending, Sent · waiting for the bot, then none", () => {
    const input = {
      messageId: "message-sent",
      text: "Investigate this failure.",
      timestamp: 1,
    };
    const mount = (message: ChatMessageModel) => (
      <Conversation bubbles>
        <ChatMessage
          message={message}
          actions={null}
          backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
          nextStepActions={null}
        />
      </Conversation>
    );
    const view = render(mount(unacceptedLocalSend(input)));
    // The row's own region: its direct child, not a nested one.
    const rowRegion = (): Element | null =>
      view.container.querySelector('.group\\/message > [role="status"]');
    const region = rowRegion();
    expect(region?.textContent).toBe("Sending");

    view.rerender(mount(acceptedLocalSend(input)));
    expect(rowRegion()).toBe(region);
    expect(region?.textContent).toBe("Sent · waiting for Deploy bot");

    view.rerender(mount(plainUserMessage(input.text)));
    expect(rowRegion()).toBe(region);
    expect(region?.textContent).toBe("");
  });

  it("draws an ordinary message with no status mark and not fainter", () => {
    render(
      <Conversation bubbles>
        <UserMessageBody
          actions={null}
          message={plainUserMessage("Investigate this failure.")}
        />
      </Conversation>,
    );

    expect(screen.queryByText(/…$/u)).toBeNull();
    expect(document.querySelector(".opacity-55")).toBeNull();
    screen.getByRole("button", { name: "Reply" });
  });

  it("shows no confirm or edit for a delete the Detailed view left waiting, and the Detailed view still has it", () => {
    const onDeleteConfirm = vi.fn();
    const actions: ChatMessageUserActions = {
      ...displayUserActions({
        onEdit: () => undefined,
        onDeleteRequest: () => undefined,
      }),
      confirmingDelete: true,
      onDeleteConfirm,
    };
    const message = plainUserMessage("Investigate this failure.");
    const { rerender } = render(
      <Conversation bubbles={false}>
        <UserMessageBody actions={actions} message={message} />
      </Conversation>,
    );
    screen.getByRole("button", { name: "Confirm delete" });

    const wrap = (bubbles: boolean): ReactNode => (
      <ChatExpansionTestProviders tileInstanceId="user-body-test-tile">
        <TabHostProvider hostId={TAB_HOST_ID}>
          <Conversation bubbles={bubbles}>
            <UserMessageBody actions={actions} message={message} />
          </Conversation>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    );
    rerender(wrap(true));
    expect(screen.queryByRole("button", { name: "Confirm delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel delete" })).toBeNull();
    expectCopyTextButtonOnly();

    rerender(wrap(false));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(onDeleteConfirm).toHaveBeenCalledTimes(1);
    screen.getByRole("button", { name: "Cancel delete" });
  });

  it("puts the editor where the bubble was while an edit is open, and the bubble is back when it ends", () => {
    const actions = editingUserActions(STRUCTURED_USER_CONTENT);
    const message = plainUserMessage("Investigate this failure.");
    const wrap = (next: ChatMessageUserActions): ReactNode => (
      <ChatExpansionTestProviders tileInstanceId="user-body-test-tile">
        <TabHostProvider hostId={TAB_HOST_ID}>
          <Conversation bubbles>
            <UserMessageBody actions={next} message={message} />
          </Conversation>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    );
    const { rerender } = rtlRender(wrap(actions));
    screen.getByRole("button", { name: "Send edit" });
    expect(
      document.querySelector("[data-courier-user-message-editor]"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();

    rerender(wrap({ ...actions, editing: null }));
    expect(screen.queryByRole("button", { name: "Send edit" })).toBeNull();
    screen.getByRole("button", { name: "Reply" });
  });

  describe("what sending an edit clears", () => {
    function editorNote(clearsLaterMessages: boolean): string | null {
      const base = editingUserActions(STRUCTURED_USER_CONTENT);
      const { editing } = base;
      if (editing === null) throw new Error("Expected an open edit");
      render(
        <Conversation bubbles>
          <UserMessageBody
            actions={{ ...base, editing: { ...editing, clearsLaterMessages } }}
            message={plainUserMessage("Investigate this failure.")}
          />
        </Conversation>,
      );
      const holder = document.querySelector(
        "[data-courier-user-message-editor]",
      );
      return holder?.querySelector(":scope > p")?.textContent ?? null;
    }

    it("says what sending clears when messages follow", () => {
      expect(editorNote(true)).toBe(
        "Sending replaces this and clears the messages after it.",
      );
    });

    it("says nothing when no message follows", () => {
      expect(editorNote(false)).toBeNull();
    });

    it("is not on the Detailed view's editor", () => {
      const base = editingUserActions(STRUCTURED_USER_CONTENT);
      const { editing } = base;
      if (editing === null) throw new Error("Expected an open edit");
      render(
        <Conversation bubbles={false}>
          <UserMessageBody
            actions={{
              ...base,
              editing: { ...editing, clearsLaterMessages: true },
            }}
            message={plainUserMessage("Investigate this failure.")}
          />
        </Conversation>,
      );
      screen.getByRole("button", { name: "Send edit" });
      expect(screen.queryByText(/Sending replaces this/)).toBeNull();
    });
  });

  describe("Edit on the bubble's line", () => {
    function renderBubble(actions: ChatMessageUserActions) {
      render(
        <Conversation bubbles>
          <UserMessageBody
            actions={actions}
            message={plainUserMessage("Investigate this failure.")}
          />
        </Conversation>,
      );
    }

    it("is there for a message that may be edited, and opens the edit", () => {
      const onEdit = vi.fn();
      renderBubble(
        displayUserActions({ onEdit, onDeleteRequest: () => undefined }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      expect(onEdit).toHaveBeenCalledTimes(1);
    });

    it("is not there for a message that may not be edited, and the rest of the line stays", () => {
      renderBubble({
        ...displayUserActions({
          onEdit: () => undefined,
          onDeleteRequest: () => undefined,
        }),
        onEdit: null,
      });
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      screen.getByRole("button", { name: "Reply" });
      expectCopyTextButtonOnly();
    });

    it("is not there while the message cannot be changed", () => {
      renderBubble({
        ...displayUserActions({
          onEdit: () => undefined,
          onDeleteRequest: () => undefined,
        }),
        enabled: false,
      });
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    });
  });

  describe("Edit and Delete in the Detailed view", () => {
    function openDetailed(actions: ChatMessageUserActions): void {
      render(
        <Conversation bubbles={false}>
          <UserMessageBody
            actions={actions}
            message={plainUserMessage("Investigate this failure.")}
          />
        </Conversation>,
      );
    }

    it("leave out Edit and keep Delete on a message that may not be edited", () => {
      openDetailed({
        ...displayUserActions({
          onEdit: () => undefined,
          onDeleteRequest: () => undefined,
        }),
        onEdit: null,
      });
      expect(screen.queryByRole("button", { name: "Edit message" })).toBeNull();
      screen.getByRole("button", { name: "Delete message" });
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Message actions" }),
        { button: 0 },
      );
      expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
      screen.getByRole("menuitem", { name: "Delete" });
    });

    it("show Edit on a message that may be edited", () => {
      const onEdit = vi.fn();
      openDetailed(
        displayUserActions({ onEdit, onDeleteRequest: () => undefined }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
      expect(onEdit).toHaveBeenCalledTimes(1);
    });
  });

  it("still offers Edit and Delete for the same message in the Detailed view", () => {
    const onEdit = vi.fn();
    render(
      <Conversation bubbles={false}>
        <UserMessageBody
          actions={displayUserActions({
            onEdit,
            onDeleteRequest: () => undefined,
          })}
          message={plainUserMessage("Investigate this failure.")}
        />
      </Conversation>,
    );

    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
      { button: 0 },
    );
    screen.getByRole("menuitem", { name: "Delete" });
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Edit" }), {
      key: "Enter",
    });
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  describe("its Message details", () => {
    const CREATED_AT = new Date(2026, 2, 3, 9, 15, 30).getTime();
    const SENT_AT = new Date(2026, 2, 3, 9, 20, 45).getTime();

    async function openDetails(
      message: ChatMessageModel,
    ): Promise<HTMLElement> {
      render(
        <TooltipProvider>
          <Conversation bubbles>
            <UserMessageBody actions={null} message={message} />
          </Conversation>
        </TooltipProvider>,
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Message details" }),
      );
      return screen.getByTestId("courier-message-details");
    }

    function detailsMessage(
      extra: Partial<ChatMessageModel>,
    ): ChatMessageModel {
      return {
        ...plainUserMessage("Investigate this failure."),
        createdAt: CREATED_AT,
        ...extra,
      };
    }

    it("says when it was sent by its send time, not the position it sorts at, and offers no Open item", async () => {
      const card = await openDetails(detailsMessage({ sentAt: SENT_AT }));

      expect(within(card).getByText("Sent").nextSibling?.textContent).toBe(
        formatFullTimestamp(SENT_AT),
      );
      expect(card.textContent).not.toContain(formatFullTimestamp(CREATED_AT));
      expect(
        within(card).queryByRole("button", { name: "Open in Detailed view" }),
      ).toBeNull();
    });

    it("says an external message was sent at the vendor's time, not its admission time", async () => {
      const occurredAt = new Date(2026, 2, 2, 18, 5, 10).getTime();
      const card = await openDetails(
        detailsMessage({
          externalMessage: {
            sender: { displayName: "Ada Lovelace", provider: "slack" },
            replyable: true,
            late: true,
            occurredAt,
          },
        }),
      );

      expect(within(card).getByText("Sent").nextSibling?.textContent).toBe(
        formatFullTimestamp(occurredAt),
      );
      expect(card.textContent).not.toContain(formatFullTimestamp(CREATED_AT));
    });

    it("says when it was sent by its creation time when no send time is recorded", async () => {
      const card = await openDetails(detailsMessage({}));

      expect(within(card).getByText("Sent").nextSibling?.textContent).toBe(
        formatFullTimestamp(CREATED_AT),
      );
    });

    it.each(["safe_point", "interrupt_restart"] as const)(
      "says a message steered by %s went into the running turn",
      async (mode) => {
        const card = await openDetails(
          detailsMessage({ steerBadge: { status: "steered", mode } }),
        );

        expect(
          within(card).getByText("Delivery").nextSibling?.textContent,
        ).toBe("Steered into the running turn");
      },
    );

    it.each([
      { name: "not steered", steerBadge: null },
      {
        name: "still waiting to be steered",
        steerBadge: { status: "requested", mode: "safe_point" } as const,
      },
    ])("says nothing of delivery for a message $name", async (input) => {
      const card = await openDetails(
        detailsMessage({ steerBadge: input.steerBadge }),
      );

      expect(within(card).queryByText("Delivery")).toBeNull();
    });

    it("has no Message details button while the message is still being sent", () => {
      render(
        <TooltipProvider>
          <Conversation bubbles>
            <UserMessageBody
              actions={null}
              message={unacceptedLocalSend({
                messageId: "message-sending",
                text: "Investigate this failure.",
                timestamp: 1,
              })}
            />
          </Conversation>
        </TooltipProvider>,
      );

      expect(
        screen.queryByRole("button", { name: "Message details" }),
      ).toBeNull();
      screen.getByRole("button", { name: "Copy text" });
    });
  });
});

describe("<UserMessageBody /> inline edit focus activity", () => {
  afterEach(() => {
    cleanup();
    resetPrimaryFocusCoordinatorForTests();
  });

  it("does not steal registered-active focus from a split partner when its tile is inactive inside a focused surface", async () => {
    const actions = editingUserActions(INLINE_EDIT_INITIAL_CONTENT);
    const baseEditing = actions.editing;
    if (baseEditing === null) throw new Error("expected editing actions");

    render(
      <PaneFocusProbeContext.Provider value={() => true}>
        <TooltipProvider>
          <UserMessageBody
            actions={{
              ...actions,
              editing: { ...baseEditing, isActive: false },
            }}
            message={{
              ...plainUserMessage("Edit this message"),
              structuredContent: INLINE_EDIT_INITIAL_CONTENT,
            }}
          />
        </TooltipProvider>
      </PaneFocusProbeContext.Provider>,
    );

    const inlineEditor = await screen.findByRole("textbox", {
      name: "Edit message",
    });

    const activePaneComposer = document.createElement("textarea");
    document.body.append(activePaneComposer);
    const activePaneFocus = vi.fn();
    const unregisterPartner = registerComposerFocus(
      "active-split-pane-composer",
      {
        focus: (isCurrent) => {
          activePaneFocus();
          if (isCurrent()) activePaneComposer.focus();
        },
        containsActiveElement: (activeElement) =>
          activeElement === activePaneComposer,
        isEligible: () => activePaneComposer.isConnected,
      },
      true,
      () => true,
    );

    try {
      expect(focusRegisteredActiveComposer()).toBe(true);
      expect(activePaneFocus).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(activePaneComposer);
      expect(document.activeElement).not.toBe(inlineEditor);
      expect(
        composerPickerMocks.useComposerPickerItems,
      ).toHaveBeenLastCalledWith(expect.objectContaining({ isActive: false }));
    } finally {
      unregisterPartner();
      activePaneComposer.remove();
    }
  });

  it("dismisses an active mention suggestion session when the inline editor loses tile activity", async () => {
    const user = userEvent.setup();
    const actions = editingUserActions(INLINE_EDIT_INITIAL_CONTENT);
    const baseEditing = actions.editing;
    if (baseEditing === null) throw new Error("expected editing actions");

    const treeFor = (isActive: boolean) => (
      <ChatExpansionTestProviders tileInstanceId="user-body-test-tile">
        <TabHostProvider hostId={TAB_HOST_ID}>
          <PaneFocusProbeContext.Provider value={() => true}>
            <TooltipProvider>
              <UserMessageBody
                actions={{
                  ...actions,
                  editing: { ...baseEditing, isActive },
                }}
                message={{
                  ...plainUserMessage("Edit this message"),
                  structuredContent: INLINE_EDIT_INITIAL_CONTENT,
                }}
              />
            </TooltipProvider>
          </PaneFocusProbeContext.Provider>
        </TabHostProvider>
      </ChatExpansionTestProviders>
    );

    const view = rtlRender(treeFor(true));
    const inlineEditor = await screen.findByRole("textbox", {
      name: "Edit message",
    });

    const pickerCall =
      composerPickerMocks.useComposerPickerItems.mock.calls.at(-1);
    if (pickerCall === undefined) throw new Error("expected picker items call");
    const pickerStore = pickerCall[0].pickerStore;

    await user.click(inlineEditor);
    await user.type(inlineEditor, " @read");

    await waitFor(() => {
      expect(pickerStore.getState().open).toBe(true);
      expect(pickerStore.getState().query).toBe("read");
    });
    expect(inlineEditor.querySelector("[data-decoration-id]")).not.toBeNull();

    view.rerender(treeFor(false));

    await waitFor(() => {
      expect(pickerStore.getState().open).toBe(false);
    });
    expect(inlineEditor.querySelector("[data-decoration-id]")).toBeNull();

    view.rerender(treeFor(true));
    await user.click(inlineEditor);
    await user.type(inlineEditor, "me");

    // The previous @read session exited cleanly, so continuing that word must
    // not drive onUpdate against the closed picker store, and a new @ trigger
    // opens a fresh mention session.
    expect(pickerStore.getState().open).toBe(false);
    expect(pickerStore.getState().query).not.toBe("readme");

    await user.type(inlineEditor, " @next");
    await waitFor(() => {
      expect(pickerStore.getState().open).toBe(true);
      expect(pickerStore.getState().query).toBe("next");
    });
  });
});
