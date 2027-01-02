import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { toast } from "sonner";
import { keepHeldBackMessage } from "@/lib/chats/held-back-message";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useStore } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatQueueState,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { ChatMessage } from "@/components/chat/chat-message";
import {
  UnsentSendContext,
  type UnsentSend,
} from "@/components/chat/waiting-send-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import {
  useUnsentMessages,
  useUnsentSends,
} from "@/hooks/chats/use-unsent-messages";
import {
  NO_FILES,
  type MessageFilesOutcome,
} from "@/lib/composer/message-files";
import { shownPayer } from "@/lib/traycer-accounts/shown-payer";
import { recoverableSend } from "@/stores/chats/chat-session-store";
import { useChatSettingsWrites } from "@/hooks/chats/use-chat-settings-writes";
import {
  installPayers,
  atlas,
  birch,
  seats,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  OLDER_TRAYCER_ACCOUNTS,
  listTraycerAccounts,
  PENDING_TRAYCER_ACCOUNTS,
  type TraycerAccounts,
} from "@/lib/traycer-accounts/traycer-accounts";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";
import {
  userMessage,
  snapshot as windowedSnapshot,
} from "@/stores/chats/__tests__/held-records-host-fixture";
import {
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

const profile = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicUpdateChatProfile: () => ({ mutateAsync: profile }),
  useEpicUpdateChatRunSettings: () => ({
    mutateAsync: () => Promise.resolve({ updated: true }),
  }),
}));

const IDENTITY = {
  epicId: "epic-unsent",
  chatId: "chat-unsent",
  hostId: "host-a",
  snapshotHostId: "host-a",
  userId: "user-1",
};
const ADDRESS = { epicId: IDENTITY.epicId, chatId: IDENTITY.chatId };
const STAGING_KEY: WorktreeStagingKey = {
  surface: "owner",
  hostId: IDENTITY.hostId,
  epicId: IDENTITY.epicId,
  ownerKind: "chat",
  ownerId: IDENTITY.chatId,
};
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};
const INTENT: WorktreeIntent = {
  entries: [
    {
      kind: "local",
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
    },
  ],
};

type SendFrame = Extract<
  LegacyChatSessionHarness["sent"][number],
  { readonly kind: "send" }
>;

function textDoc(...lines: readonly string[]): JsonContent {
  return {
    type: "doc",
    content: lines.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  };
}

const TYPED = textDoc("fix the login bug");
/** What submission made of `TYPED`: the host is given this, not the draft. */
const WIRE = textDoc("fix the login bug", "converted");

let harness: LegacyChatSessionHarness;

beforeEach(() => {
  globalThis.ResizeObserver = DeliverableResizeObserver;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
  harness = createLegacyChatSessionHarness(IDENTITY);
  snapshot({ status: "idle", items: [] });
});

afterEach(() => {
  cleanup();
  harness.handle.dispose();
  toast.dismiss();
  localStorage.clear();
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  useComposerDraftStore.setState({ drafts: {} });
  useWorktreeIntentStagingStore.getState().clear(STAGING_KEY);
});

function snapshot(queue: ChatQueueState): void {
  act(() =>
    emitLegacySnapshot(harness.callbacks(), IDENTITY, {
      queue,
      pendingFallback: undefined,
      pendingReturn: undefined,
    }),
  );
}

function reconnect(): void {
  act(() =>
    harness.callbacks().onConnectionStatus("reconnecting", null, null, null),
  );
  snapshot({ status: "idle", items: [] });
}

function sends() {
  return harness.sent.flatMap((frame) =>
    frame.kind === "send" ? [frame] : [],
  );
}

function lastSend() {
  const frame = sends().at(-1);
  if (frame === undefined) throw new Error("expected a send");
  return frame;
}

function send(): string {
  return sendWithSettings(SETTINGS);
}

function sendWithSettings(settings: ChatRunSettings): string {
  harness.handle.store.getState().sendMessage({
    content: sendable(WIRE),
    sender: { type: "user", userId: "user-1" },
    settings,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: TYPED, browserAnnotations: [] },
  });
  return lastSend().messageId;
}

function answer(status: "accepted" | "rejected", reason: string | null): void {
  act(() =>
    harness.callbacks().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: IDENTITY.epicId,
      chatId: IDENTITY.chatId,
      clientActionId: lastSend().clientActionId,
      action: "send",
      status,
      reason,
      code: status === "rejected" ? "SEND_REFUSED" : null,
      backgroundStopTaskIds: [],
      token: null,
    }),
  );
}

/** Sends once and leaves the missing-ack message unsent through reconnects. */
function loseToReconnects(): string {
  const messageId = send();
  reconnect();
  reconnect();
  return messageId;
}

/** The host's queue holding the message `frame` sent. */
function queuedAs(frame: SendFrame): ChatQueueState {
  const { messageId, sender, settings, accountContext } = frame;
  return {
    status: "running",
    items: [
      {
        kind: "prompt",
        queueItemId: "queue-1",
        messageId,
        message: { kind: "user", content: WIRE, browserAnnotations: [] },
        sender,
        settings,
        accountContext,
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 4,
        updatedAt: 4,
      },
    ],
  };
}

interface MountedUnsent {
  readonly rerender: () => void;
  readonly result: {
    readonly current: {
      readonly ids: readonly string[];
      readonly offers: ReadonlyMap<string, UnsentSend> | null;
    };
  };
}

const suppliedNow = (): Promise<MessageFilesOutcome> =>
  Promise.resolve({ kind: "supplied", files: NO_FILES });

interface RetryContext {
  accounts: TraycerAccounts;
  refusal: () => string | null;
  confirm: (dispatch: () => boolean) => boolean | Promise<boolean>;
}
const ordinary: RetryContext = {
  accounts: PENDING_TRAYCER_ACCOUNTS,
  refusal: () => null,
  confirm: (dispatch) => dispatch(),
};

function mountUnsent(canAct: boolean): MountedUnsent {
  return mountUnsentWith(canAct, () => false, suppliedNow, ordinary);
}

function mountUnsentWith(
  canAct: boolean,
  isQueueEditOpen: () => boolean,
  supplyFiles: () => Promise<MessageFilesOutcome>,
  context: RetryContext,
): MountedUnsent {
  const draftTarget = plainRestoreTarget(IDENTITY.epicId, IDENTITY.chatId);
  return renderHook(() => {
    const state = useStore(harness.handle.store);
    const messages = [
      ...useUnsentMessages({ state, userId: "user-1", ...ADDRESS }),
    ];
    for (const id of state.unconfirmedSendActionIds) {
      const message = recoverableSend(state.pendingActions[id], null);
      if (message) messages.push({ ...message, ...IDENTITY });
    }
    const offers = useUnsentSends({
      messages,
      handle: harness.handle,
      hostId: IDENTITY.hostId,
      ...ADDRESS,
      canAct,
      draftTarget,
      isQueueEditOpen,
      accountChangeRefusal: context.refusal,
      payer: shownPayer(context.accounts),
      supplyFiles,
      send: (_message, _content, dispatch) => context.confirm(dispatch),
    });
    return { ids: messages.map(({ messageId }) => messageId), offers };
  });
}

function offerFor(hook: MountedUnsent, messageId: string): UnsentSend {
  const offer = hook.result.current.offers?.get(messageId);
  if (offer === undefined) throw new Error("expected an unsent message");
  return offer;
}

async function retry(hook: MountedUnsent, messageId: string): Promise<void> {
  const before = sends().length;
  act(() => offerFor(hook, messageId).retry?.());
  await waitFor(() => expect(sends()).toHaveLength(before + 1));
}

describe("a send lost to a reconnect", () => {
  it.each(["retry", "edit"] as const)(
    "takes the present Traycer payer on %s of a lost message",
    async (action) => {
      const original = {
        ...SETTINGS,
        harnessId: "traycer" as const,
        profileId: "traycer:team:team-b",
      };
      const messageId = sendWithSettings(original);
      reconnect();
      reconnect();
      const { store } = harness.handle;
      const chat = store.getState().chat;
      if (!chat) throw new Error("missing chat snapshot");
      const current = { ...original, profileId: "traycer:team:team-a" };
      store.setState({ chat: { ...chat, settings: current } });
      const hook = mountUnsent(true);
      const recover = vi.spyOn(store.getState(), "recoverUnsentMessage");
      await act(async () => {
        const press = offerFor(hook, messageId)[action];
        if (!press) throw new Error("missing recovery action");
        press();
        const [result] = recover.mock.results;
        if (result.type !== "return") throw new Error("recovery did not start");
        await result.value;
      });
      if (action === "retry") {
        expect(lastSend()).toMatchObject({
          messageId,
          settings: current,
          accountContext: { type: "TEAM", teamId: "team-a" },
        });
      } else {
        expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(TYPED);
        expect(store.getState().currentComposerSettings).toEqual(current);
      }
    },
  );

  it("keeps a missing-ack send unsent instead of sending it again", () => {
    const messageId = send();
    const [first] = sends();
    reconnect();

    expect(first).not.toHaveProperty("spoken");
    expect(sends()).toEqual([first]);
    const state = harness.handle.store.getState();
    expect(state.pendingActions).toEqual({});
    expect(state.pendingUserMessages).toEqual([]);
    expect(state.failedSendRestoration).toBeNull();
    expect(mountUnsent(true).result.current.ids).toEqual([messageId]);
  });

  it("stays in the chat as unsent through repeated reconnects, with no notice or composer restore", () => {
    const messageId = loseToReconnects();

    const hook = mountUnsent(true);
    expect(hook.result.current.ids).toEqual([messageId]);
    expect(offerFor(hook, messageId).reason).toBeNull();
    const state = harness.handle.store.getState();
    expect(state.pendingActions).toEqual({});
    expect(state.pendingUserMessages).toEqual([]);
    expect(state.failedSendRestoration).toBeNull();
    expect(state.errorNotices).toEqual([]);
    expect(sends()).toHaveLength(1);
  });

  it("keeps several, oldest first", () => {
    const first = send();
    const second = send();
    reconnect();
    reconnect();
    expect(mountUnsent(true).result.current.ids).toEqual([first, second]);
  });

  it("says why when the host refuses a user-requested retry", async () => {
    const messageId = send();
    reconnect();
    await retry(mountUnsent(true), messageId);
    answer("rejected", "The folder is gone.");

    const hook = mountUnsent(true);
    expect(offerFor(hook, messageId).reason).toBe("The folder is gone.");
    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toBeNull();
    expect(state.errorNotices).toEqual([]);
  });

  it("is saved, and comes back after a restart", async () => {
    const messageId = loseToReconnects();
    const saved = localStorage.getItem(
      recordMapStorageKey(persistKey(STORE_KEYS.unsentMessages), messageId),
    );
    expect(saved).not.toBeNull();
    // A window that has not read storage yet, without writing over it.
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => undefined);
    useUnsentMessageStore.setState({ messages: {} });
    setItem.mockRestore();
    await useUnsentMessageStore.persist.rehydrate();
    expect(mountUnsent(true).result.current.ids).toEqual([messageId]);
  });

  it("stays in this window when storage refuses it", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    const messageId = loseToReconnects();
    const hook = mountUnsent(true);
    expect(hook.result.current.ids).toEqual([messageId]);
    act(() => offerFor(hook, messageId).remove());
    expect(hook.result.current.ids).toEqual([]);
    setItem.mockRestore();
  });

  it("is dropped once the host shows the message after all", () => {
    loseToReconnects();
    const hook = mountUnsent(true);
    snapshot(queuedAs(lastSend()));
    expect(hook.result.current.ids).toEqual([]);
  });
});

describe("who pays on Retry", () => {
  const unnamed: ChatRunSettings = { ...SETTINGS, harnessId: "traycer" };
  const first = { ...unnamed, profileId: "traycer:team:team-a" };
  const second = { ...unnamed, profileId: "traycer:team:team-b" };
  beforeEach(() => {
    installPayers(IDENTITY.hostId, birch);
  });

  function move(settings: ChatRunSettings) {
    const { store } = harness.handle;
    const chat = store.getState().chat;
    if (!chat) throw new Error("missing chat");
    act(() =>
      store.setState({
        chat: { ...chat, settings },
        currentComposerSettings: settings,
      }),
    );
  }

  function lost(settings: ChatRunSettings) {
    const id = sendWithSettings(settings);
    reconnect();
    reconnect();
    move(first);
    return id;
  }

  function press(hook: MountedUnsent, id: string) {
    const start = vi.spyOn(
      harness.handle.store.getState(),
      "recoverUnsentMessage",
    );
    const retry = offerFor(hook, id).retry;
    if (!retry) throw new Error("missing Retry");
    act(retry);
    const result = start.mock.results.at(-1);
    start.mockRestore();
    if (result?.type !== "return") throw new Error("recovery did not start");
    return result.value;
  }

  async function changing() {
    const answer = Promise.withResolvers<{ updated: boolean }>();
    const asked = Promise.withResolvers<void>();
    profile.mockImplementationOnce(() => {
      asked.resolve();
      return answer.promise;
    });
    const { result } = renderHook(() =>
      useChatSettingsWrites({
        ...ADDRESS,
        handle: harness.handle,
        keptPicksChat: IDENTITY,
      }),
    );
    const changed = result.current.changeAccount(second, first.profileId);
    await asked.promise;
    return {
      refusal: result.current.accountChangeRefusal,
      finish: async () => {
        await act(async () => {
          answer.resolve({ updated: true });
          await changed;
        });
      },
    };
  }

  it("holds Retry while a pick is outstanding and sends on the account taken", async () => {
    const id = lost(first);
    const change = await changing();
    const hook = mountUnsentWith(true, () => false, suppliedNow, {
      ...ordinary,
      refusal: change.refusal,
    });
    act(() => {
      offerFor(hook, id).retry?.();
    });
    const during = sends();
    const notices = toast.getToasts();
    await change.finish();
    expect(during).toHaveLength(1);
    expect(notices).toMatchObject([
      { title: "The account is changing. Try again in a moment." },
    ]);
    await act(async () => {
      await press(hook, id);
    });
    expect(sends()).toHaveLength(2);
    expect(lastSend()).toMatchObject({
      messageId: id,
      settings: second,
      accountContext: birch,
    });
  });

  it.each(["files", "folders"])(
    "keeps the message when the payer changes while Retry checks %s",
    async (step) => {
      const id = lost(first);
      const started = Promise.withResolvers<void>();
      const ready = Promise.withResolvers<void>();
      const hold = async () => {
        started.resolve();
        await ready.promise;
      };
      const hook = mountUnsentWith(
        true,
        () => false,
        async () => {
          if (step === "files") await hold();
          return suppliedNow();
        },
        {
          ...ordinary,
          confirm: async (dispatch) => {
            if (step === "folders") await hold();
            return dispatch();
          },
        },
      );
      const done = press(hook, id);
      await started.promise;
      move(second);
      await act(async () => {
        ready.resolve();
        await done;
      });
      expect(sends()).toHaveLength(1);
      expect(hook.result.current.ids).toEqual([id]);
      expect(toast.getToasts()).toMatchObject([
        { title: "The account changed. Try again." },
      ]);
    },
  );

  it("resends the identical unanswered frame even during another account pick", async () => {
    move(first);
    const id = sendWithSettings(first);
    const frame = lastSend();
    harness.handle.store.setState({
      unconfirmedSendActionIds: new Set([frame.clientActionId]),
    });
    move({ ...first, profileId: "traycer:personal" });
    const change = await changing();
    const hook = mountUnsentWith(true, () => false, suppliedNow, {
      ...ordinary,
      refusal: change.refusal,
    });
    try {
      await act(async () => {
        await press(hook, id);
      });
    } finally {
      await change.finish();
    }
    expect(sends()).toEqual([frame, frame]);
  });

  it.each(["press", "dispatch"])(
    "holds Retry while the unnamed payer is unresolved at %s",
    async (step) => {
      const id = lost(first);
      move(unnamed);
      const listed = listTraycerAccounts({
        payers: { kind: "personal-and-seats" },
        chosen: birch,
        teams: seats,
      });
      const context: RetryContext = {
        ...ordinary,
        accounts: step === "press" ? PENDING_TRAYCER_ACCOUNTS : listed,
      };
      const files = Promise.withResolvers<MessageFilesOutcome>();
      const started = Promise.withResolvers<void>();
      const hook = mountUnsentWith(
        true,
        () => false,
        step === "press"
          ? suppliedNow
          : () => {
              started.resolve();
              return files.promise;
            },
        context,
      );
      if (step === "press") {
        const retry = offerFor(hook, id).retry;
        if (!retry) throw new Error("missing Retry");
        act(retry);
      } else {
        const done = press(hook, id);
        await started.promise;
        context.accounts = PENDING_TRAYCER_ACCOUNTS;
        hook.rerender();
        await act(async () => {
          files.resolve(await suppliedNow());
          await done;
        });
      }
      expect(sends()).toHaveLength(1);
      expect(hook.result.current.ids).toEqual([id]);
      expect(toast.getToasts()).toMatchObject([{ title: "Loading accounts" }]);
      if (step === "press") {
        context.accounts = listed;
        hook.rerender();
        await act(async () => {
          await press(hook, id);
        });
        expect(sends()).toHaveLength(2);
        expect(lastSend()).toMatchObject({
          messageId: id,
          settings: second,
          accountContext: birch,
        });
      }
    },
  );
  it("replays an unanswered send unchanged while the unnamed payer is unresolved", async () => {
    move(unnamed);
    const id = sendWithSettings(first);
    const frame = lastSend();
    harness.handle.store.setState({
      unconfirmedSendActionIds: new Set([frame.clientActionId]),
    });
    const hook = mountUnsent(true);
    await act(async () => {
      await press(hook, id);
    });
    expect(sends()).toEqual([frame, frame]);
  });
  it("retries on 10.25 without waiting for accounts", async () => {
    recordNegotiatedHostManifest(IDENTITY.hostId, {
      "providers.list": { major: 10, minor: 25 },
    });
    const id = lost(unnamed);
    move(unnamed);
    const hook = mountUnsentWith(true, () => false, suppliedNow, {
      ...ordinary,
      accounts: OLDER_TRAYCER_ACCOUNTS,
    });
    await act(async () => {
      await press(hook, id);
    });
    expect(sends()).toHaveLength(2);
    expect(lastSend()).toMatchObject({
      messageId: id,
      settings: unnamed,
      accountContext: birch,
    });
  });

  it.each([null, second.profileId])(
    "charges the shown account on an unnamed chat instead of the saved %s",
    async (profileId) => {
      const id = lost({ ...unnamed, profileId });
      move(unnamed);
      const accounts = listTraycerAccounts({
        payers: { kind: "personal-and-seats" },
        chosen: atlas,
        teams: seats,
      });
      const hook = mountUnsentWith(true, () => false, suppliedNow, {
        ...ordinary,
        accounts,
      });
      await act(async () => {
        await press(hook, id);
      });
      expect(sends()).toHaveLength(2);
      expect(lastSend()).toMatchObject({
        messageId: id,
        settings: first,
        accountContext: atlas,
      });
    },
  );
});

describe("Retry", () => {
  it("reuses the unanswered message and action ids, and keeps the saved copy until the host has it", async () => {
    const messageId = loseToReconnects();
    const [original] = sends();
    const hook = mountUnsent(true);
    await retry(hook, messageId);

    expect(sends()).toHaveLength(2);
    const { clientActionId, ...retried } = lastSend();
    expect(clientActionId).toBe(original.clientActionId);
    expect(retried).toEqual({
      ...retried,
      messageId,
      content: WIRE,
      settings: SETTINGS,
      accountContext: original.accountContext,
    });
    // The pending send draws it now.
    expect(hook.result.current.ids).toEqual([]);
    expect(Object.keys(useUnsentMessageStore.getState().messages)).toEqual([
      messageId,
    ]);

    answer("accepted", null);
    expect(useUnsentMessageStore.getState().messages).toEqual({});
  });

  it.each([
    { hostId: IDENTITY.hostId, folders: INTENT },
    { hostId: "host-before-the-move", folders: null },
  ])(
    "carries its folders only on the computer they are on ($hostId)",
    async ({ hostId, folders }) => {
      useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, INTENT);
      const messageId = loseToReconnects();
      useUnsentMessageStore.setState(({ messages }) => ({
        messages: { [messageId]: { ...messages[messageId], hostId } },
      }));
      await retry(mountUnsent(true), messageId);
      expect(lastSend().worktreeIntent).toEqual(folders);
    },
  );

  it("goes back to unsent when its connection drops, without another resend", async () => {
    const messageId = loseToReconnects();
    const hook = mountUnsent(true);
    await retry(hook, messageId);
    reconnect();

    expect(sends()).toHaveLength(2);
    expect(hook.result.current.ids).toEqual([messageId]);
  });

  it("shows it is working while the message's files are read, and sends once", async () => {
    const messageId = loseToReconnects();
    const files = Promise.withResolvers<MessageFilesOutcome>();
    const hook = mountUnsentWith(
      true,
      () => false,
      () => files.promise,
      ordinary,
    );
    act(() => offerFor(hook, messageId).retry?.());
    expect(offerFor(hook, messageId).retrying).toBe(true);
    act(() => offerFor(hook, messageId).retry?.());

    await act(async () => {
      files.resolve({ kind: "supplied", files: NO_FILES });
      await files.promise;
    });
    await waitFor(() => expect(sends()).toHaveLength(2));
    answer("rejected", "The folder is gone.");
    await waitFor(() => expect(offerFor(hook, messageId).retrying).toBe(false));
    expect(sends()).toHaveLength(2);
  });

  it("is not offered while the chat cannot send", () => {
    const messageId = loseToReconnects();
    expect(offerFor(mountUnsent(false), messageId).retry).toBeNull();
  });
});

describe("Edit", () => {
  it("puts the typed text ahead of a newer draft, with the message's folders", async () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, INTENT);
    const messageId = loseToReconnects();
    expect(readStagedWorktreeIntent(STAGING_KEY)).toBeNull();
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, textDoc("newer draft"), null);
    const hook = mountUnsent(true);
    act(() => offerFor(hook, messageId).edit());
    await waitFor(() => expect(hook.result.current.ids).toEqual([]));

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
      textDoc("fix the login bug", "newer draft"),
    );
    expect(readStagedWorktreeIntent(STAGING_KEY)).toEqual(INTENT);
  });

  it("puts a message kept for a new owner in the box with its own settings and folders", async () => {
    const { snapshotHostId: _snapshot, ...chat } = IDENTITY;
    const kept = keepHeldBackMessage(
      {
        ...chat,
        messageId: "held-back",
        content: WIRE,
        restoreContent: TYPED,
        browserAnnotations: [],
        sender: { type: "user", userId: IDENTITY.userId },
        settings: SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        deliveryPolicy: "auto",
        worktreeIntent: INTENT,
        sentAt: 1,
      },
      false,
    );
    expect(kept).toBe(true);
    const session = harness.handle.store.getState();
    session.setCurrentComposerSettings({ ...SETTINGS, model: "picked-since" });
    const hook = mountUnsent(true);
    expect(offerFor(hook, "held-back")).toMatchObject({
      reason: HOST_OWNER_CHANGED_MESSAGE,
      deliveryUnknown: false,
    });
    act(() => offerFor(hook, "held-back").edit());
    await waitFor(() => expect(hook.result.current.ids).toEqual([]));

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(TYPED);
    expect(
      harness.handle.store.getState().currentComposerSettings,
    ).toMatchObject({
      model: SETTINGS.model,
      permissionMode: SETTINGS.permissionMode,
    });
    expect(readStagedWorktreeIntent(STAGING_KEY)).toEqual(INTENT);
  });

  it("keeps the message, and says why, while a queued message is being edited", () => {
    const messageId = loseToReconnects();
    const hook = mountUnsentWith(true, () => true, suppliedNow, ordinary);
    act(() => offerFor(hook, messageId).edit());

    expect(hook.result.current.ids).toEqual([messageId]);
    expect(toast.getToasts()).toMatchObject([
      { title: "Finish editing the queued message first." },
    ]);
  });

  it.each([
    { draft: null, model: "gpt-5-codex" },
    { draft: textDoc("newer draft"), model: "newer-model" },
  ])("leaves the composer on $model", async ({ draft, model }) => {
    const messageId = loseToReconnects();
    if (draft !== null)
      useComposerDraftStore.getState().replaceDraft(ADDRESS, draft, null);
    harness.handle.store
      .getState()
      .setCurrentComposerSettings({ ...SETTINGS, model: "newer-model" });
    const hook = mountUnsent(true);
    act(() => offerFor(hook, messageId).edit());
    await waitFor(() => expect(hook.result.current.ids).toEqual([]));
    expect(harness.handle.store.getState().currentComposerSettings?.model).toBe(
      model,
    );
  });
});

describe("a spoken send", () => {
  /** Words said on a call: the message box never held them. */
  function sendSpoken(): string {
    harness.handle.store.getState().sendMessage({
      content: sendable(WIRE),
      sender: { type: "user", userId: "user-1" },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: null,
      spoken: true,
    });
    return lastSend().messageId;
  }

  function expectUnsentAndNothingElse(
    messageId: string,
    reason: string | null,
  ): void {
    expect(offerFor(mountUnsent(true), messageId).reason).toBe(reason);
    const state = harness.handle.store.getState();
    expect(state.pendingActions).toEqual({});
    expect(state.pendingUserMessages).toEqual([]);
    expect(state.failedSendRestoration).toBeNull();
    expect(state.errorNotices).toEqual([]);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
      readComposerDraftSnapshot({ ...ADDRESS, chatId: "untouched" }).content,
    );
  }

  it("goes out once more after a reconnect, and leaves nothing behind once accepted", () => {
    sendSpoken();
    const [first] = sends();
    reconnect();
    expect(first.spoken).toBe(true);
    expect(sends()).toEqual([first, first]);

    answer("accepted", null);

    expect(harness.handle.store.getState().pendingActions).toEqual({});
    expect(useUnsentMessageStore.getState().messages).toEqual({});
  });

  it.each([
    { when: "the first time", drop: () => undefined, sent: 1 },
    { when: "on the resend", drop: reconnect, sent: 2 },
  ])(
    "stays in the chat as unsent when refused $when, with nothing for the message box",
    ({ drop, sent }) => {
      const messageId = sendSpoken();
      drop();
      answer("rejected", "The folder is gone.");

      expectUnsentAndNothingElse(messageId, "The folder is gone.");
      expect(sends()).toHaveLength(sent);
    },
  );

  it("stays spoken through a Retry that is lost and one that is refused", async () => {
    const messageId = sendSpoken();
    answer("rejected", "The folder is gone.");

    await retry(mountUnsent(true), messageId);
    reconnect();
    expectUnsentAndNothingElse(messageId, null);

    await retry(mountUnsent(true), messageId);
    answer("rejected", "Still gone.");

    expectUnsentAndNothingElse(messageId, "Still gone.");
    expect(sends().map((frame) => [frame.messageId, frame.spoken])).toEqual([
      [messageId, true],
      [messageId, true],
      [messageId, true],
    ]);
    expect(useUnsentMessageStore.getState().messages[messageId].spoken).toBe(
      true,
    );
  });

  it.each([
    { state: "has not answered", hear: () => undefined, kept: 1 },
    { state: "accepted", hear: () => answer("accepted", null), kept: 1 },
    {
      state: "accepted and recorded",
      hear: () => {
        answer("accepted", null);
        record();
      },
      kept: 0,
    },
    { state: "recorded but not answered", hear: record, kept: 0 },
  ])(
    "keeps a send the host $state, when its session ends, as $kept unsent",
    ({ hear, kept }) => {
      const messageId = sendSpoken();
      hear();

      act(() => harness.handle.dispose());

      expect(Object.keys(useUnsentMessageStore.getState().messages)).toEqual(
        [messageId].slice(0, kept),
      );
    },
  );

  it.each([
    {
      where: "in the transcript",
      show: ({ messageId }: SendFrame) => {
        const opened = windowedSnapshot({
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userMessage(messageId, 2)],
        });
        act(() => {
          harness.callbacks().onConnectionStatus("open", null, null, null);
          harness.callbacks().onWindowedSnapshot({
            ...opened,
            epicId: IDENTITY.epicId,
            chatId: IDENTITY.chatId,
          });
        });
      },
      left: 0,
    },
    {
      where: "in the queue",
      show: (frame: SendFrame) => snapshot(queuedAs(frame)),
      left: 0,
    },
    {
      where: "nowhere",
      show: () => snapshot({ status: "idle", items: [] }),
      left: 1,
    },
  ])(
    "leaves $left unsent of an accepted send once the chat is opened again and shows it $where",
    ({ show, left }) => {
      const messageId = sendSpoken();
      answer("accepted", null);
      const frame = lastSend();
      act(() => harness.handle.dispose());
      expect(Object.keys(useUnsentMessageStore.getState().messages)).toEqual([
        messageId,
      ]);

      harness = createLegacyChatSessionHarness(IDENTITY);
      show(frame);

      expect(Object.keys(useUnsentMessageStore.getState().messages)).toEqual(
        [messageId].slice(0, left),
      );
    },
  );

  /** The host's transcript takes the message sent last. */
  function record(): void {
    const { messageId, sender } = lastSend();
    act(() =>
      harness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: IDENTITY.epicId,
        chatId: IDENTITY.chatId,
        message: {
          role: "user",
          messageId,
          sender,
          message: { kind: "user", content: WIRE, browserAnnotations: [] },
          timestamp: 2,
          sessionAnchor: null,
        },
      }),
    );
  }

  function turn(inProgress: boolean): void {
    act(() =>
      harness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: IDENTITY.epicId,
        chatId: IDENTITY.chatId,
        runStatus: inProgress ? "running" : "idle",
        activeTurn: null,
        turnInProgress: inProgress,
      }),
    );
  }

  function expectLostAndKept(messageId: string): void {
    expectUnsentAndNothingElse(messageId, null);
    expect(useUnsentMessageStore.getState().messages[messageId].spoken).toBe(
      true,
    );
    expect(harness.handle.store.getState().acceptedActions).toEqual({});
  }

  it.each([
    { news: "the live frame", settle: () => turn(false) },
    {
      news: "a snapshot",
      settle: () => snapshot({ status: "idle", items: [] }),
    },
  ])(
    "keeps an accepted send as unsent when $news says the turn settled without recording it",
    ({ settle }) => {
      const messageId = sendSpoken();
      answer("accepted", null);
      expect(harness.handle.store.getState().pendingUserMessages).toHaveLength(
        1,
      );

      settle();
      snapshot({ status: "idle", items: [] });

      expectLostAndKept(messageId);
      expect(sends()).toHaveLength(1);
    },
  );

  /** Said while a turn runs, so queued with no row of its own, and accepted. */
  function sendSpokenToQueue(): string {
    turn(true);
    const messageId = sendSpoken();
    expect(harness.handle.store.getState().pendingUserMessages).toEqual([]);
    answer("accepted", null);
    return messageId;
  }

  it("keeps an accepted queued send as unsent when the connection drops before the queue shows it", () => {
    const messageId = sendSpokenToQueue();

    reconnect();

    expectLostAndKept(messageId);
  });

  it("keeps nothing of a queued send the queue showed before it was cancelled", () => {
    sendSpokenToQueue();
    act(() =>
      harness.callbacks().onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: IDENTITY.epicId,
        chatId: IDENTITY.chatId,
        queue: queuedAs(lastSend()),
      }),
    );

    reconnect();

    expect(useUnsentMessageStore.getState().messages).toEqual({});
    expect(sends()).toHaveLength(1);
  });

  function keepSpoken(settings: ChatRunSettings): void {
    harness.handle.store.getState().keepSpokenMessage(
      {
        content: sendable(WIRE),
        sender: { type: "user", userId: "user-1" },
        settings,
        attachments: [],
        deliveryPolicy: "auto",
        restore: null,
        spoken: true,
      },
      "resume",
    );
  }

  it.each(["unnamed", "named", "older"])(
    "handles held speech without a view (%s)",
    (kind) => {
      installPayers(IDENTITY.hostId, birch);
      const older = kind === "older";
      if (older)
        recordNegotiatedHostManifest(IDENTITY.hostId, {
          "providers.list": { major: 10, minor: 25 },
        });
      const unnamed: ChatRunSettings = {
        ...SETTINGS,
        harnessId: "traycer",
        profileId: null,
      };
      const paid = { ...unnamed, profileId: "traycer:personal" };
      const kept = older
        ? unnamed
        : { ...unnamed, profileId: "traycer:team:team-a" };
      const { store } = harness.handle;
      const chat = store.getState().chat;
      if (!chat) throw new Error("missing chat");
      store.setState({
        chat: { ...chat, settings: kind === "named" ? paid : unnamed },
      });
      harness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, "held");
      keepSpoken(kept);
      const [waiting] = Object.keys(useUnsentMessageStore.getState().messages);
      expect(sends()).toEqual([]);
      harness.callbacks().onConnectionStatus("open", null, null, "continued");
      if (kind === "unnamed") {
        expect(sends()).toEqual([]);
        expect(
          useUnsentMessageStore.getState().messages[waiting],
        ).toMatchObject({
          spoken: true,
          settings: kept,
          accountContext: atlas,
        });
        expect(offerFor(mountUnsent(true), waiting).retry).toBeTypeOf(
          "function",
        );
      } else
        expect(sends()).toMatchObject([
          {
            spoken: true,
            settings: older ? unnamed : paid,
            accountContext: older ? birch : { type: "PERSONAL" },
          },
        ]);
    },
  );

  it("sends words kept while a held connection was down when it goes on, with no new snapshot", () => {
    act(() =>
      harness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, "held"),
    );
    keepSpoken(SETTINGS);
    expect(sends()).toEqual([]);

    act(() =>
      harness.callbacks().onConnectionStatus("open", null, null, "continued"),
    );

    expect(sends()).toMatchObject([{ spoken: true }]);
  });

  it("sends words kept while the chat was away once more when the new connection drops before the answer", () => {
    act(() =>
      harness.callbacks().onConnectionStatus("reconnecting", null, null, null),
    );
    keepSpoken(SETTINGS);
    snapshot({ status: "idle", items: [] });
    const [first] = sends();

    reconnect();

    expect(sends()).toEqual([first, first]);
    expect(mountUnsent(true).result.current.ids).toEqual([]);
  });

  it("does not send words kept while the chat was away once the person deleted them", () => {
    act(() =>
      harness.callbacks().onConnectionStatus("reconnecting", null, null, null),
    );
    keepSpoken(SETTINGS);
    const [messageId] = Object.keys(useUnsentMessageStore.getState().messages);
    const hook = mountUnsent(false);

    act(() => offerFor(hook, messageId).remove());
    snapshot({ status: "idle", items: [] });

    expect(sends()).toEqual([]);
  });

  it("opens the words said in the message box on Edit", async () => {
    const messageId = sendSpoken();
    answer("rejected", "The folder is gone.");
    const hook = mountUnsent(true);

    act(() => offerFor(hook, messageId).edit());
    await waitFor(() => expect(hook.result.current.ids).toEqual([]));

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(WIRE);
  });
});

describe("the unsent row", () => {
  it("shows the reason and its three actions, and Delete removes it", async () => {
    const messageId = send();
    reconnect();
    await retry(mountUnsent(true), messageId);
    answer("rejected", "The folder is gone.");
    const hook = mountUnsent(false);
    const view = () => (
      <TooltipProvider delayDuration={0}>
        <ChatExpansionTestProviders tileInstanceId="unsent-row">
          <TabHostProvider hostId="host-a">
            <UnsentSendContext value={hook.result.current.offers}>
              <ChatMessage
                message={{
                  ...makeMessage(1, "user"),
                  id: messageId,
                  statusLabel: "Sending",
                }}
                actions={null}
                backgroundToolBlockIds={new Set()}
                nextStepActions={null}
              />
            </UnsentSendContext>
          </TabHostProvider>
        </ChatExpansionTestProviders>
      </TooltipProvider>
    );
    render(view());

    expect(screen.getByRole("status").textContent).toBe("Not sent");
    expect(screen.getByText("Not sent: The folder is gone.")).not.toBeNull();
    const retryButton = screen.getByRole("button", {
      name: "Retry unsent message",
    });
    expect(retryButton.hasAttribute("disabled")).toBe(true);
    screen.getByRole("button", { name: "Edit unsent message" });
    await userEvent.click(
      screen.getByRole("button", { name: "Delete unsent message" }),
    );
    expect(hook.result.current.ids).toEqual([]);
  });
});

describe("Retry while the chat's computer changes owner", () => {
  const PERSONAL = sandboxHostEntry(IDENTITY.hostId, null);
  const TEAM = sandboxHostEntry(IDENTITY.hostId, {
    id: "team-1",
    name: "Team",
  });

  beforeEach(() => installHostDirectoryRows([PERSONAL]));
  afterEach(() => resetHostDirectoryRows());

  const lines = () =>
    toast.getToasts().map((shown) => ("title" in shown ? shown.title : null));

  async function retryAcross(row: typeof PERSONAL, messageId: string) {
    const before = sends().length;
    const files = Promise.withResolvers<MessageFilesOutcome>();
    const supply = vi.fn(() => files.promise);
    const view = mountUnsentWith(true, () => false, supply, ordinary);
    act(() => view.result.current.offers?.get(messageId)?.retry?.());
    await waitFor(() => expect(supply).toHaveBeenCalledTimes(1));
    installHostDirectoryRows([row]);
    await act(async () => {
      files.resolve({ kind: "supplied", files: NO_FILES });
      await files.promise;
    });
    return { messageId, sentAgain: () => sends().length - before };
  }

  /** A message the host refused, so it surely never arrived. */
  function refused(): string {
    const messageId = loseToReconnects();
    useUnsentMessageStore.setState(({ messages }) => ({
      messages: {
        ...messages,
        [messageId]: { ...messages[messageId], reason: "The host refused it." },
      },
    }));
    return messageId;
  }

  it("keeps the message as not sent, and sends nothing", async () => {
    const messageId = refused();
    const { sentAgain } = await retryAcross(TEAM, messageId);
    await waitFor(() => expect(lines()).toEqual([HOST_OWNER_CHANGED_MESSAGE]));
    expect(sentAgain()).toBe(0);
    expect(useUnsentMessageStore.getState().messages[messageId]).toMatchObject({
      content: WIRE,
      restoreContent: TYPED,
      settings: SETTINGS,
    });
  });

  it("sends again when the owner is the same", async () => {
    const { sentAgain } = await retryAcross(PERSONAL, loseToReconnects());
    await waitFor(() => expect(sentAgain()).toBe(1));
  });

  it("compares with the owner of the press when none can be read as it goes", async () => {
    const { sentAgain } = await retryAcross(
      sandboxHostEntryWithoutOwner(IDENTITY.hostId),
      refused(),
    );
    await waitFor(() => expect(sentAgain()).toBe(1));
    installHostDirectoryRows([TEAM]);
    expect(hostDispatchIsCurrent(lastSend())).toBe(false);
  });

  it("offers words that were said again as unconfirmed, also on another Retry", async () => {
    harness.handle.store.getState().sendMessage({
      content: sendable(WIRE),
      sender: { type: "user", userId: "user-1" },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: null,
      spoken: true,
    });
    const { messageId } = lastSend();
    installHostDirectoryRows([TEAM]);
    reconnect();
    const view = mountUnsentWith(
      true,
      () => false,
      () => {
        installHostDirectoryRows([PERSONAL]);
        return Promise.resolve({ kind: "supplied", files: NO_FILES });
      },
      ordinary,
    );
    const offer = view.result.current.offers?.get(messageId);
    expect(offer).toMatchObject({ deliveryUnknown: true, reason: null });
    act(() => offer?.retry?.());
    await waitFor(() =>
      expect(lines()).toEqual([
        "Couldn't retry this message. Check the chat before trying again.",
      ]),
    );
    expect(sends()).toHaveLength(1);
  });

  it.each([
    { how: "the connection drops", lose: () => reconnect(), shown: true },
    {
      how: "the chat closes",
      lose: () => harness.handle.dispose(),
      shown: undefined,
    },
  ])(
    "keeps words unconfirmed, under their own id, when $how after they went again",
    async ({ lose, shown }) => {
      harness.handle.store.getState().sendMessage({
        content: sendable(WIRE),
        sender: { type: "user", userId: "user-1" },
        settings: SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: null,
        spoken: true,
      });
      const { messageId, clientActionId } = lastSend();
      installHostDirectoryRows([TEAM]);
      reconnect();
      const view = mountUnsentWith(
        true,
        () => false,
        () => Promise.resolve({ kind: "supplied", files: NO_FILES }),
        ordinary,
      );
      act(() => view.result.current.offers?.get(messageId)?.retry?.());
      await waitFor(() => expect(sends()).toHaveLength(2));
      expect(lastSend()).toMatchObject({ messageId, clientActionId });

      act(() => lose());

      expect(readUnsentMessage(messageId)).toMatchObject({
        reason: null,
        unconfirmedActionId: clientActionId,
      });
      // A closed chat shows no offer; the next one to open reads the row.
      expect(view.result.current.offers?.get(messageId)?.deliveryUnknown).toBe(
        shown,
      );
    },
  );

  it("does not say a message that may have arrived wasn't sent", async () => {
    const { sentAgain } = await retryAcross(TEAM, loseToReconnects());
    await waitFor(() =>
      expect(lines()).toEqual([
        "Couldn't retry this message. Check the chat before trying again.",
      ]),
    );
    expect(sentAgain()).toBe(0);
  });

  it.each([
    { owner: "changed", row: TEAM, again: 0 },
    { owner: "the same", row: PERSONAL, again: 1 },
  ])(
    "takes the owner of the press, before its turn among windows: $owner",
    async ({ row, again }) => {
      const turn = Promise.withResolvers<void>();
      const request = vi.fn(
        async (
          _name: string,
          _options: LockOptions,
          act: (lock: Lock | null) => Promise<void>,
        ) => {
          await turn.promise;
          await act({ name: "retry", mode: "exclusive" });
        },
      );
      const before = Object.getOwnPropertyDescriptor(navigator, "locks");
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: { request },
      });
      onTestFinished(() => {
        if (before === undefined) Reflect.deleteProperty(navigator, "locks");
        else Object.defineProperty(navigator, "locks", before);
      });
      const messageId = refused();
      const sentBefore = sends().length;
      const view = mountUnsentWith(
        true,
        () => false,
        () => Promise.resolve({ kind: "supplied", files: NO_FILES }),
        ordinary,
      );
      act(() => view.result.current.offers?.get(messageId)?.retry?.());
      expect(request).toHaveBeenCalled();
      installHostDirectoryRows([row]);
      await act(async () => {
        turn.resolve();
        await turn.promise;
      });
      if (again === 0)
        await waitFor(() =>
          expect(lines()).toEqual([HOST_OWNER_CHANGED_MESSAGE]),
        );
      await waitFor(() => expect(sends().length - sentBefore).toBe(again));
    },
  );
});
