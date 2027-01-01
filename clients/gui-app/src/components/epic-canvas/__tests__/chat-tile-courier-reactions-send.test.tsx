import {
  REACTIONS_MINOR,
  botConversation,
  openPicker,
  reactButton,
} from "./chat-tile-courier-reactions-harness";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import type {
  ProviderCliState,
  ProviderManagedInstallState,
} from "@traycer/protocol/host/provider-schemas";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { NO_COURIER_REACTIONS } from "@/components/courier/courier-reaction-pairing";
import { usePersonReactionsValue } from "@/components/epic-canvas/renderers/use-person-reactions-value";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  installPayers,
  atlas,
  birch,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { shownPayer } from "@/lib/traycer-accounts/shown-payer";
import { PENDING_TRAYCER_ACCOUNTS } from "@/lib/traycer-accounts/traycer-accounts";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  EPIC_ID,
  hostState,
  QUEUED_SETTINGS,
  queuedPromptItem,
} from "./chat-tile-queue-edit-harness";
import { laneHostId } from "./chat-tile-old-history-harness";
import {
  SEND_BLOCK_ID,
  SEND_RECORD_ID,
} from "./chat-tile-courier-reactions-fixtures";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

// The tab's computer's `providers.list`, which its mock client never answers.
// `null` leaves the real query.
const tabProviders = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    providers: null as ReadonlyArray<ProviderCliState> | null,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish: (providers: ReadonlyArray<ProviderCliState>): void => {
      state.providers = providers;
      listeners.forEach((listener) => listener());
    },
  };
  return state;
});
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-list-query")
      >();
    const { useSyncExternalStore } = await import("react");
    const removedProfiles: [] = [];
    return {
      ...actual,
      useProvidersListForClient: (
        client: Parameters<typeof actual.useProvidersListForClient>[0],
        activity: Parameters<typeof actual.useProvidersListForClient>[1],
      ) => {
        const query = actual.useProvidersListForClient(client, activity);
        const providers = useSyncExternalStore(
          tabProviders.subscribe,
          () => tabProviders.providers,
        );
        return providers === null
          ? query
          : {
              ...query,
              data: { providers, traycerProfileScope: "personal-and-seats" },
            };
      },
      useFollowedAccounts: (
        client: Parameters<typeof actual.useFollowedAccounts>[0],
        follows: boolean,
      ) => {
        const accounts = actual.useFollowedAccounts(client, follows);
        const providers = useSyncExternalStore(
          tabProviders.subscribe,
          () => tabProviders.providers,
        );
        return providers === null ? accounts : { providers, removedProfiles };
      },
    };
  },
);

// A finger's pointer, under which a bubble's actions open on a tap.
const pointer = vi.hoisted(() => ({ coarse: false }));
vi.mock("@/hooks/ui/use-coarse-pointer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-coarse-pointer")>()),
  useCoarsePointer: () => pointer.coarse,
}));

beforeEach(() => {
  tabProviders.providers = null;
  pointer.coarse = false;
});

/** What the tab's computer says about installing the chat's Claude Code. */
function publishClaudeInstall(pack: ProviderManagedInstallState): void {
  act(() => tabProviders.publish([providerRow("claude-code", pack)]));
}

const PREPARING = "Preparing Claude Code… 40%";

function toastTexts(): string[] {
  return toast
    .getToasts()
    .flatMap((entry) =>
      "title" in entry && typeof entry.title === "string" ? [entry.title] : [],
    );
}

/** A finger's tap on the words of the bot's bubble. */
async function tapBotBubble(): Promise<void> {
  const words = screen.getByText(
    "The release notes are consistent with the changelog.",
  );
  // With the keyboard down: the composer takes focus as the tile mounts here,
  // which a phone does not do.
  const focused = document.activeElement;
  if (focused instanceof HTMLElement) act(() => focused.blur());
  // jsdom's stand-in geometry gives the message box the list's whole height,
  // which would leave no message on screen for the overlay to open over.
  for (const list of document.querySelectorAll<HTMLElement>(
    '[style*="--transcript-end-inset"]',
  )) {
    list.style.setProperty("--transcript-end-inset", "0px");
  }
  fireEvent.pointerDown(words);
  fireEvent.click(words);
  await settleLegendList();
}

const STAGED_PICK: WorktreeIntent = {
  entries: [
    {
      kind: "worktree",
      scripts: null,
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "feat-staged",
        source: "main",
        carryUncommittedChanges: false,
      },
    },
  ],
};

/** The chat actions a reaction uses, each recording its calls. */
interface RecordingActions {
  readonly sendMessage: Mock<ChatActions["sendMessage"]>;
  readonly queueCancel: Mock<ChatActions["queueCancel"]>;
}

async function pickHeart(): Promise<void> {
  openPicker();
  fireEvent.click(await screen.findByRole("button", { name: "Heart" }));
}

const STAGING_KEY: WorktreeStagingKey = {
  surface: "owner",
  hostId: "",
  epicId: EPIC_ID,
  ownerKind: "chat",
  ownerId: CHAT_ARTIFACT.id,
};

describe("React on a bot's bubble, through the chat tile", () => {
  it("waits for the payer before sending a reaction on the remembered team", async () => {
    await botConversation(REACTIONS_MINOR);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((h) => h.chatId === CHAT_ARTIFACT.id);
    const chat = handle?.store.getState().chat;
    if (!handle || !chat) throw new Error("missing chat");
    act(() => {
      installPayers(laneHostId(), birch);
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("traycer", "traycer:team:team-a");
      handle.store.setState({
        chat: {
          ...chat,
          settings: {
            ...QUEUED_SETTINGS,
            harnessId: "traycer",
            profileId: null,
          },
        },
      });
    });
    const before = toastTexts().length;
    await pickHeart();
    expect(chatHarness.sent.filter((f) => f.kind === "send")).toEqual([]);
    expect(toastTexts().slice(before)).toEqual(["Loading accounts"]);
    act(() => tabProviders.publish([]));
    await pickHeart();
    expect(chatHarness.sent.filter((f) => f.kind === "send")).toMatchObject([
      { settings: { profileId: "traycer:team:team-a" }, accountContext: atlas },
    ]);
  });

  it("sends the reaction with nothing of the composer: no restore copy, no attachments, the chat's own settings, and the staged worktree pick untouched", async () => {
    await botConversation(REACTIONS_MINOR);
    const stagingKey = { ...STAGING_KEY, hostId: laneHostId() };
    const stagingSlot = worktreeStagingKeyString(stagingKey);
    useWorktreeIntentStagingStore.getState().setIntent(stagingKey, STAGED_PICK);
    // The composer's own model pick differs from the chat's stored settings.
    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(
          EPIC_ID,
          laneHostId(),
          { ...QUEUED_SETTINGS, model: "composer-model" },
          Date.now(),
        );
    });
    const before = chatHarness.sent.length;

    await pickHeart();

    await waitFor(() => {
      expect(chatHarness.sent.length).toBeGreaterThan(before);
    });
    const frame = chatHarness.sent.at(-1);
    if (frame?.kind !== "send") throw new Error("expected a send frame");
    expect(frame.content).toEqual(
      personReactionContent({
        onMessageId: SEND_RECORD_ID,
        onBlockId: SEND_BLOCK_ID,
        emoji: "❤️",
      }),
    );
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
    expect(frame.worktreeIntent).toBeNull();
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[stagingSlot],
    ).toEqual(STAGED_PICK);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((each) => each.chatId === CHAT_ARTIFACT.id);
    const pending = handle?.store.getState().pendingUserMessages ?? [];
    expect(pending).toHaveLength(1);
    expect(pending[0]?.restore).toBeNull();
    expect(pending[0]?.attachments).toEqual([]);
  });

  it.each([
    [false, "auto"],
    [true, "after_safe_point"],
  ] as const)(
    "with a turn running = %s, is delivered %s",
    async (running, policy) => {
      hostState.turnRunning = running;
      await botConversation(REACTIONS_MINOR);

      await pickHeart();

      await waitFor(() => {
        expect(chatHarness.sent.at(-1)?.kind).toBe("send");
      });
      const frame = chatHarness.sent.at(-1);
      if (frame?.kind !== "send") throw new Error("expected a send frame");
      expect(frame.deliveryPolicy).toBe(policy);
    },
  );

  it("keeps React off while the agent installs, saying why at a press, and sends once installed", async () => {
    await botConversation(REACTIONS_MINOR);
    publishClaudeInstall({ status: "downloading", percent: 40 });
    const sentBefore = chatHarness.sent.length;
    const toastsBefore = toastTexts().length;
    expect(reactButton()?.getAttribute("aria-disabled")).toBe("true");

    openPicker();
    await settleLegendList();

    expect(screen.queryByRole("button", { name: "Heart" })).toBeNull();
    expect(chatHarness.sent).toHaveLength(sentBefore);
    expect(toastTexts().slice(toastsBefore)).toEqual([PREPARING]);

    publishClaudeInstall({ status: "installed" });
    expect(reactButton()?.getAttribute("aria-disabled")).toBeNull();
    await pickHeart();
    await waitFor(() => {
      expect(chatHarness.sent.at(-1)?.kind).toBe("send");
    });
  });

  it("sends nothing and says why when a reaction is picked from a row opened before the install began", async () => {
    await botConversation(REACTIONS_MINOR);
    openPicker();
    const heart = await screen.findByRole("button", { name: "Heart" });
    publishClaudeInstall({ status: "downloading", percent: 40 });
    const sentBefore = chatHarness.sent.length;
    const toastsBefore = toastTexts().length;

    fireEvent.click(heart);
    await settleLegendList();

    expect(chatHarness.sent).toHaveLength(sentBefore);
    expect(toastTexts().slice(toastsBefore)).toEqual([PREPARING]);
  });

  it("sends nothing from the phone's message menu during an install, says why and closes it, and sends once installed", async () => {
    setLegendListScrollContainerScrollHeightOverride(700);
    pointer.coarse = true;
    await botConversation(REACTIONS_MINOR);
    await settleLegendList();
    await tapBotBubble();
    const heart = screen.getByRole("button", { name: "Heart" });
    publishClaudeInstall({ status: "downloading", percent: 40 });
    const sentBefore = chatHarness.sent.length;
    const toastsBefore = toastTexts().length;

    fireEvent.click(heart);
    await settleLegendList();

    expect(chatHarness.sent).toHaveLength(sentBefore);
    expect(toastTexts().slice(toastsBefore)).toEqual([PREPARING]);
    expect(
      screen.queryByRole("dialog", { name: "Message actions" }),
    ).toBeNull();

    publishClaudeInstall({ status: "installed" });
    await tapBotBubble();
    fireEvent.click(screen.getByRole("button", { name: "Heart" }));
    await settleLegendList();

    expect(
      chatHarness.sent.slice(sentBefore).map((frame) => frame.kind),
    ).toEqual(["send"]);
  });

  it("keeps one react callback as the chat's settings and actions are renewed, and a press uses the latest of both", async () => {
    await botConversation(REACTIONS_MINOR);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((each) => each.chatId === CHAT_ARTIFACT.id);
    if (handle === undefined) throw new Error("expected the chat's session");
    const queue = handle.store.getState().queue;
    const hostId = laneHostId();
    const actions = (): RecordingActions => ({
      sendMessage: vi.fn<ChatActions["sendMessage"]>(),
      queueCancel: vi.fn<ChatActions["queueCancel"]>(),
    });
    const earlier = actions();
    const later = actions();
    const sendWaitsRefusal = () => null;
    const payer = shownPayer(PENDING_TRAYCER_ACCOUNTS);
    const view = renderHook(
      (props: {
        readonly settings: ChatRunSettings;
        readonly chatActions: RecordingActions;
      }) =>
        usePersonReactionsValue({
          store: handle.store,
          reactions: NO_COURIER_REACTIONS,
          viewerUserId: "owner-1",
          hostId,
          settings: props.settings,
          payer,
          canSend: true,
          sendWaitsRefusal,
          chatActions: props.chatActions,
          queue,
        }),
      {
        initialProps: { settings: QUEUED_SETTINGS, chatActions: earlier },
      },
    );
    const react = view.result.current.react;
    if (react === null) throw new Error("expected to be able to react");
    const renewed = { ...QUEUED_SETTINGS, model: "renewed-model" };

    view.rerender({ settings: renewed, chatActions: later });

    expect(view.result.current.react).toBe(react);
    act(() => {
      react({
        onMessageId: SEND_RECORD_ID,
        onBlockId: SEND_BLOCK_ID,
        emoji: "❤️",
      });
    });
    expect(earlier.sendMessage).not.toHaveBeenCalled();
    expect(later.sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ settings: renewed }),
    );
  });

  describe("a reaction the host parks in a paused queue", () => {
    function emitQueued(status: "pending" | "paused"): void {
      const item = {
        ...queuedPromptItem(
          "held-reaction",
          personReactionContent({
            onMessageId: SEND_RECORD_ID,
            onBlockId: SEND_BLOCK_ID,
            emoji: "❤️",
          }),
        ),
        status,
      };
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: { status: "running", items: [item] },
        });
      });
    }

    function cancels(): number {
      return chatHarness.sent.filter((frame) => frame.kind === "queueCancel")
        .length;
    }

    it("is cancelled once, and not again when the queue is drawn again", async () => {
      await botConversation(REACTIONS_MINOR);
      emitQueued("pending");
      expect(cancels()).toBe(0);

      emitQueued("paused");
      await waitFor(() => {
        expect(cancels()).toBe(1);
      });
      emitQueued("paused");
      await settleLegendList();

      expect(cancels()).toBe(1);
      const frame = chatHarness.sent.find(
        (sent) => sent.kind === "queueCancel",
      );
      if (frame?.kind !== "queueCancel") throw new Error("expected a cancel");
      expect(frame.queueItemId).toBe("held-reaction");
    });

    it("is cancelled once on a connection, though the same paused queue comes again while the cancel is pending and after each refusal", async () => {
      await botConversation(REACTIONS_MINOR);

      for (let refusal = 0; refusal < 2; refusal += 1) {
        emitQueued("paused");
        await waitFor(() => {
          expect(cancels()).toBeGreaterThanOrEqual(1);
        });
        const frame = chatHarness.sent.findLast(
          (sent) => sent.kind === "queueCancel",
        );
        if (frame?.kind !== "queueCancel") throw new Error("expected a cancel");
        // Drawn again while the cancel is still on its way to the host.
        emitQueued("paused");
        act(() => {
          chatHarness.callbacks().onActionAck({
            kind: "actionAck",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            clientActionId: frame.clientActionId,
            action: "queueCancel",
            status: "rejected",
            reason: "Not allowed.",
            code: "ACTION_REJECTED",
            backgroundStopTaskIds: [],
            token: null,
          });
        });
      }
      emitQueued("paused");
      await settleLegendList();

      expect(cancels()).toBe(1);
    });
  });
});
