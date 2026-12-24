import {
  REACTIONS_MINOR,
  botConversation,
  openPicker,
  reactButton,
} from "./chat-tile-courier-reactions-harness";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type {
  ProviderCliState,
  ProviderManagedInstallState,
} from "@traycer/protocol/host/provider-schemas";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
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
        return providers === null ? query : { ...query, data: { providers } };
      },
    };
  },
);

beforeEach(() => {
  tabProviders.providers = null;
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
