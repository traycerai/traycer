import { bindReconnectOwner } from "./chat-tile-queue-edit-stubs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  keepReturningBox,
  readReturningBox,
} from "@/lib/composer/returning-box";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { ChatPersonWriteRefusal } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import {
  effectiveChatAccessVerdict,
  effectiveChatRole,
  type ChatSessionStoreHandle,
  type ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";
import {
  chatPowersNotice,
  conflictChatNotice,
  unavailableAccessNotice,
  unconfirmedAccessNotice,
} from "@/lib/bots-in-tasks/chat-powers";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { listedCloneComputer } from "../renderers/__tests__/listed-clone-wire-test-support";
import {
  liveCloneFixture,
  NO_CONNECTOR_ACCOUNT,
  submitCapture,
} from "./chat-tile-queue-edit-captures";

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () =>
      liveCloneFixture.current === null
        ? null
        : {
            hostClient: liveCloneFixture.current.spine,
            directory: liveCloneFixture.current.directory,
            auth: NO_CONNECTOR_ACCOUNT,
          },
  };
});
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  renderChatTile,
  resetQueueEditTileTest,
  saveEdit,
} from "./chat-tile-queue-edit-harness";
import { waitForOpenConversation } from "./chat-tile-migration-reason-harness";

const OWNER_ID = "owner-1";
const OLDER_NOTICE =
  /^This bot is on .+, which runs an older Traycer\. Update Traycer there to use it from here\.$/;

interface TrackedStreamHarness {
  readonly sent: ChatSubscribeClientFrame[];
  readonly openedCount: () => number;
  readonly closedCount: () => number;
  readonly latestCallbacks: () => ChatStreamCallbacks;
  setAccessPublicationSupported(supported: boolean): void;
  emitSnapshotVerdict(options: {
    readonly access: "owner" | "viewer";
    readonly chatRole: ChatRoleFact;
    readonly accessVerdict: ChatAccessVerdict;
    readonly publication: ChatPublicationFact;
    readonly messageDelivery?: ChatMessageDeliveryV142;
  }): void;
  emitPreV163Snapshot(options: {
    readonly access: "owner" | "viewer";
    readonly chatKind?: ChatKind | null;
    readonly personWriteRefusal?: ChatPersonWriteRefusal | null;
  }): void;
  emitAccessChanged(
    chatRole: ChatRoleFact,
    accessVerdict: ChatAccessVerdict,
    publication: ChatPublicationFact,
  ): void;
}

function installTrackedStream(options: {
  readonly autoOpen: boolean;
  readonly accessPublicationSupported: boolean;
}): TrackedStreamHarness {
  let supported = options.accessPublicationSupported;
  let opened = 0;
  let closed = 0;
  let latest: ChatStreamCallbacks | null = null;
  const sent: ChatSubscribeClientFrame[] = [];

  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    opened += 1;
    latest = callbacks;
    if (options.autoOpen) {
      setTimeout(() => {
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(callbacks, "owner", []);
      }, 0);
    }
    const client: ChatStreamClientHandle = {
      sendAction: (frame) => {
        sent.push(frame);
      },
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => supported,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => {
        closed += 1;
      },
    };
    return client;
  });

  const requireCallbacks = (): ChatStreamCallbacks => {
    if (latest === null) throw new Error("expected active chat stream");
    return latest;
  };

  return {
    sent,
    openedCount: () => opened,
    closedCount: () => closed,
    latestCallbacks: requireCallbacks,
    setAccessPublicationSupported: (nextSupported) => {
      supported = nextSupported;
    },
    emitSnapshotVerdict: (input) => {
      const callbacks = requireCallbacks();
      act(() => {
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(
          {
            ...callbacks,
            onSnapshot: (frame) => {
              callbacks.onSnapshot({
                ...frame,
                snapshot: {
                  ...frame.snapshot,
                  access: {
                    role: input.access,
                    ownerUserId: OWNER_ID,
                    canAct: input.access === "owner",
                  },
                  chatRole: input.chatRole,
                  accessVerdict: input.accessVerdict,
                  publication: input.publication,
                  ...(input.messageDelivery === undefined
                    ? {}
                    : { messageDelivery: input.messageDelivery }),
                },
              });
            },
          },
          input.access,
          [],
        );
      });
    },
    emitPreV163Snapshot: (input) => {
      const callbacks = requireCallbacks();
      act(() => {
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(
          {
            ...callbacks,
            onSnapshot: (frame) => {
              const {
                chatRole: _chatRole,
                accessVerdict: _accessVerdict,
                publication: _publication,
                ...preV163Snapshot
              } = frame.snapshot;
              callbacks.onSnapshot({
                ...frame,
                snapshot: {
                  ...preV163Snapshot,
                  access: {
                    role: input.access,
                    ownerUserId:
                      input.access === "owner" ? OWNER_ID : "other-owner",
                    canAct: input.access === "owner",
                  },
                  ...(input.chatKind === undefined
                    ? {}
                    : { chatKind: input.chatKind }),
                  ...(input.personWriteRefusal === undefined
                    ? {}
                    : { personWriteRefusal: input.personWriteRefusal }),
                },
              });
            },
          },
          input.access,
          [],
        );
      });
    },
    emitAccessChanged: (chatRole, accessVerdict, publication) => {
      const callbacks = requireCallbacks();
      act(() => {
        callbacks.onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole,
          accessVerdict,
          publication,
        });
      });
    },
  };
}

function tileChatHandle(): ChatSessionStoreHandle {
  const handle = __getChatSessionRegistryForTests().peek(
    EPIC_ID,
    CHAT_ARTIFACT.id,
    CHAT_ARTIFACT.hostId,
  );
  if (handle === null) throw new Error("expected mounted chat session handle");
  return handle;
}

function handleStateAccess(handle: ChatSessionStoreHandle) {
  return handle.store.getState().access;
}

describe("ChatTile T5 access & publication verdicts", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
    resetQueueEditTileTest();
    hostState.turnRunning = false;
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    useInitialChatHandoffStore.getState().resetForTests();
    liveCloneFixture.current = null;
  });

  afterEach(() => {
    resetNegotiatedManifests();
    useInitialChatHandoffStore.getState().resetForTests();
    liveCloneFixture.current = null;
    cleanUpQueueEditTileTest();
  });

  it("remembers the message box for the next page only while the person may write", async () => {
    setHostedSignIn(true);
    onTestFinished(() => setHostedSignIn(false));
    const kept = () =>
      readReturningBox({
        userId: OWNER_ID,
        hostId: CHAT_ARTIFACT.hostId,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
      });
    const stream = installTrackedStream({
      autoOpen: true,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitForOpenConversation();
    expect(kept()).toEqual(hostState.sessionSettings);

    stream.emitSnapshotVerdict({
      access: "viewer",
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "not-owner" },
      publication: { kind: "published" },
    });

    expect(kept()).toBeNull();
  });

  it("still remembers the message box of a chat that names no settings yet", async () => {
    setHostedSignIn(true);
    onTestFinished(() => setHostedSignIn(false));
    const chat = {
      userId: OWNER_ID,
      hostId: CHAT_ARTIFACT.hostId,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
    };
    keepReturningBox(chat, QUEUED_SETTINGS);
    hostState.sessionSettings = null;
    useSettingsStore.setState({
      defaultSelection: { harnessId: "claude", modelSlug: "", profileId: null },
    });
    installTrackedStream({
      autoOpen: true,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitForOpenConversation();

    expect(tileChatHandle().store.getState().currentComposerSettings).toBe(
      null,
    );
    expect(readReturningBox(chat)).toEqual(QUEUED_SETTINGS);
  });

  it("forgets the message box of a chat whose computer no longer opens it", async () => {
    setHostedSignIn(true);
    onTestFinished(() => setHostedSignIn(false));
    const chat = {
      userId: OWNER_ID,
      hostId: CHAT_ARTIFACT.hostId,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
    };
    keepReturningBox(chat, hostState.sessionSettings);
    const stream = installTrackedStream({
      autoOpen: false,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitFor(() => expect(stream.openedCount()).toBe(1));
    expect(readReturningBox(chat)).not.toBeNull();

    act(() =>
      stream.latestCallbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "FORBIDDEN",
            reason: "not yours",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      ),
    );

    await waitFor(() => expect(readReturningBox(chat)).toBeNull());
  });

  it("keeps Send usable without a Checking access bar and waits for the new grant", async () => {
    await bindReconnectOwner();
    const stream = installTrackedStream({
      autoOpen: true,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitForOpenConversation();
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
          QUEUED_CONTENT,
          null,
        );
    });

    const handle = tileChatHandle();
    expect(effectiveChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "allowed",
    });
    await waitFor(() => {
      const initialSend = screen.getByRole("button", { name: "Send" });
      expect(initialSend.getAttribute("aria-disabled")).toBeNull();
    });

    // Reconnect opens generation 2 before its snapshot arrives: the last
    // confirmed verdict and role keep the composer open while the message waits.
    act(() => {
      stream
        .latestCallbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      stream.latestCallbacks().onConnectionStatus("open", null, null, null);
    });

    expect(effectiveChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "allowed",
    });
    expect(effectiveChatRole(handle.store.getState())).toEqual({
      kind: "bot",
    });
    expect(screen.queryByTestId("chat-access-pending")).toBeNull();
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.getAttribute("aria-disabled")).toBeNull();
    expect(await saveEdit(submitCapture.onSubmitMessage)).toBe(true);
    expect(await screen.findByText("Sends when reconnected")).toBeTruthy();
    expect(stream.sent).toEqual([]);
    stream.emitSnapshotVerdict({
      access: "owner",
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
    await waitFor(() =>
      expect(stream.sent.map((frame) => frame.kind)).toEqual(["send"]),
    );
  });

  it("keeps the last verdict on a < 1.63 reconnect, hides older-host Update/Clone from viewers, shows older-host for acting owners, and honors 1.52-1.62 personWrite", async () => {
    const stream = installTrackedStream({
      autoOpen: true,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitForOpenConversation();
    const handle = tileChatHandle();

    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, ["epic.listChatRecords"]);
    stream.setAccessPublicationSupported(false);
    act(() => {
      stream
        .latestCallbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      stream.latestCallbacks().onConnectionStatus("open", null, null, null);
    });

    // Open on < 1.63 before its snapshot arrives keeps the last stated verdict
    // in force (no eager older-host).
    expect(effectiveChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "allowed",
    });
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.queryByTestId("chat-older-computer-update")).toBeNull();

    // Viewer on an older host gets refused('not-owner'), never the older-host notice.
    stream.emitPreV163Snapshot({ access: "viewer" });
    expect(effectiveChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "refused",
      code: "not-owner",
    });
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.queryByTestId("chat-older-computer-update")).toBeNull();
    expect(screen.queryByTestId("chat-older-computer-clone")).toBeNull();

    // Acting owner on an older host gets unavailable('older-host').
    stream.emitPreV163Snapshot({ access: "owner" });
    expect(effectiveChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "unavailable",
      reason: "older-host",
    });
    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    // Missing handshake AND missing personWrite -> missing-chat-facts, never older-host.
    resetNegotiatedManifests();
    stream.emitPreV163Snapshot({ access: "owner" });
    expect(effectiveChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "unavailable",
      reason: "missing-chat-facts",
    });
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.getByText(unavailableAccessNotice("bot"))).not.toBeNull();

    // 1.52-1.62 host sending personWrite stays writable and reacts to personWriteChanged.
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, [
      "epic.listChatRecords",
      "epic.retryChatMigration",
    ]);
    stream.emitPreV163Snapshot({
      access: "owner",
      chatKind: "bot",
      personWriteRefusal: null,
    });
    expect(effectiveChatAccessVerdict(handle.store.getState())).toEqual({
      kind: "allowed",
    });
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();

    act(() => {
      stream.latestCallbacks().onPersonWriteChanged({
        kind: "personWriteChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatKind: null,
        personWriteRefusal: {
          code: "CHAT_BEING_UPDATED",
          reason: "This chat is read-only until its update finishes.",
        },
      });
    });
    expect(
      screen.getByText(chatPowersNotice("updating", "bot")),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(stream.sent).toEqual([]);
  });

  it("ignores stale snapshot.access role and canAct once accessPublicationChanged updates the verdict", async () => {
    hostState.turnRunning = true;
    const stream = installTrackedStream({
      autoOpen: false,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitFor(() => {
      expect(stream.openedCount()).toBe(1);
    });

    stream.emitSnapshotVerdict({
      access: "viewer",
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "not-owner" },
      publication: { kind: "published" },
    });
    await waitFor(() => {
      expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    });

    // `accessPublicationChanged` moves the verdict to `refused("updating")` and
    // then `allowed` without mutating `state.access` (`role: "viewer", canAct: false`).
    stream.emitAccessChanged(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
      { kind: "published" },
    );
    expect(handleStateAccess(tileChatHandle())).toEqual({
      role: "viewer",
      ownerUserId: OWNER_ID,
      canAct: false,
    });
    const stopWhileUpdating = screen.getByRole("button", {
      name: "Stop",
    });
    expect(stopWhileUpdating.hasAttribute("disabled")).toBe(false);

    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "allowed" },
      { kind: "published" },
    );
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(false);

    // Dropping to `reconnecting` must not revert to `Read-only viewer.` from stale `state.access.role`.
    act(() => {
      stream
        .latestCallbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
  });

  it("renders read-only surfaces on read-only-pool and not-owner, even when snapshot.access.canAct is true", async () => {
    const stream = installTrackedStream({
      autoOpen: false,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitFor(() => {
      expect(stream.openedCount()).toBe(1);
    });

    stream.emitSnapshotVerdict({
      access: "owner",
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "read-only-pool" },
      publication: { kind: "published" },
    });

    await waitFor(() => {
      expect(
        document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
      ).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(submitCapture.onSubmitMessage).toBeNull();

    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "refused", code: "not-owner" },
      { kind: "published" },
    );

    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(submitCapture.onSubmitMessage).toBeNull();
  });

  it("holds opening handoffs and follow-ups on read-only-pool, not-owner, and a reconnect until allowed on the current epoch", async () => {
    const target = listedCloneComputer(CHAT_ARTIFACT.hostId, OWNER_ID);
    liveCloneFixture.current = {
      hostId: CHAT_ARTIFACT.hostId,
      spine: target.spine,
      directory: target.directory,
    };
    const stream = installTrackedStream({
      autoOpen: false,
      accessPublicationSupported: true,
    });
    const scope = {
      hostId: CHAT_ARTIFACT.hostId,
      userId: OWNER_ID,
      epicId: EPIC_ID,
    };
    const handoffStore = useInitialChatHandoffStore.getState();
    handoffStore.register({
      ...scope,
      chatId: CHAT_ARTIFACT.id,
      content: QUEUED_CONTENT,
      settings: QUEUED_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "msg-opening",
      clientActionId: "cai-opening",
      createdAt: 1,
    });
    handoffStore.markChatCreated(scope, CHAT_ARTIFACT.id);
    handoffStore.attachFollowUps(scope, CHAT_ARTIFACT.id, "msg-opening", [
      {
        text: "Follow up after opening",
        messageId: "msg-follow-up",
        clientActionId: "cai-follow-up",
        accountContext: { type: "PERSONAL" },
      },
    ]);
    handoffStore.markWaitingChat(scope);

    renderChatTile();
    await waitFor(() => {
      expect(stream.openedCount()).toBe(1);
    });

    // Even when snapshot.access.canAct is true, read-only-pool and not-owner do
    // not dispatch the opening send or drain follow-ups.
    stream.emitSnapshotVerdict({
      access: "owner",
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "read-only-pool" },
      publication: { kind: "published" },
    });
    expect(stream.sent).toEqual([]);

    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "refused", code: "not-owner" },
      { kind: "published" },
    );
    expect(stream.sent).toEqual([]);

    // Opening becomes allowed on generation 1 -> initial message sends, while
    // follow-up waits on messageDelivery === "pending".
    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "allowed" },
      { kind: "published" },
    );
    await waitFor(() => {
      expect(stream.sent).toHaveLength(1);
    });
    const openingFrame = stream.sent[0];
    if (openingFrame.kind !== "send") {
      throw new Error("expected initial send frame");
    }
    expect(openingFrame.messageId).toBe("msg-opening");

    act(() => {
      stream.latestCallbacks().onMessageDeliveryChanged({
        kind: "messageDeliveryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        delivery: {
          messageId: "msg-opening",
          revision: 1,
          worktreeIntent: null,
          state: { phase: "pending" },
        },
      });
    });

    // Reconnect before generation 2's snapshot lands, then transition delivery
    // to "started": the kept `allowed` keeps the controls usable, but the
    // follow-ups wait for the new connection's own answer.
    act(() => {
      stream
        .latestCallbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      stream.latestCallbacks().onConnectionStatus("open", null, null, null);
      stream.latestCallbacks().onMessageDeliveryChanged({
        kind: "messageDeliveryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        delivery: {
          messageId: "msg-opening",
          revision: 2,
          worktreeIntent: null,
          state: {
            phase: "started",
            turnId: "turn-opening",
            assistantMessageId: "assistant-opening",
          },
        },
      });
    });
    expect(stream.sent).toHaveLength(1);

    // Generation 2 snapshot with read-only-pool still holds the follow-up.
    stream.emitSnapshotVerdict({
      access: "owner",
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "read-only-pool" },
      publication: { kind: "published" },
      messageDelivery: {
        messageId: "msg-opening",
        revision: 2,
        worktreeIntent: null,
        state: {
          phase: "started",
          turnId: "turn-opening",
          assistantMessageId: "assistant-opening",
        },
      },
    });
    expect(stream.sent).toHaveLength(1);

    // Allowed on generation 2 -> follow-up drains immediately.
    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "allowed" },
      { kind: "published" },
    );
    await waitFor(() => {
      expect(stream.sent).toHaveLength(2);
    });
    const followUpFrame = stream.sent[1];
    if (followUpFrame.kind !== "send") {
      throw new Error("expected follow-up send frame");
    }
    expect(followUpFrame.messageId).toBe("msg-follow-up");
  });

  it("shows unavailable read-error notice with Retry and Report, keeps the subscriber, and sends once allowed arrives", async () => {
    const stream = installTrackedStream({
      autoOpen: false,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitFor(() => {
      expect(stream.openedCount()).toBe(1);
    });

    stream.emitSnapshotVerdict({
      access: "owner",
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "unavailable", reason: "read-error" },
      publication: { kind: "unavailable", reason: "read-error" },
    });

    await waitFor(() => {
      expect(screen.getByText(unavailableAccessNotice("bot"))).not.toBeNull();
    });
    expect(screen.getByTestId("chat-access-retry")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(stream.closedCount()).toBe(0);
    expect(stream.openedCount()).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject({
      code: "chat-access:unavailable",
      message: unavailableAccessNotice("bot"),
    });

    // Unconfirmed access offers Retry without Report issue.
    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "unavailable", reason: "task-role-unconfirmed" },
      { kind: "published" },
    );
    expect(screen.getByText(unconfirmedAccessNotice("bot"))).not.toBeNull();
    expect(screen.getByTestId("chat-access-retry")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    // Recovery on the SAME subscriber opens the composer and enables sending.
    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "allowed" },
      { kind: "published" },
    );
    expect(stream.closedCount()).toBe(0);
    expect(stream.openedCount()).toBe(1);
    expect(screen.queryByText(unconfirmedAccessNotice("bot"))).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();

    expect(await saveEdit(submitCapture.onSubmitMessage)).toBe(true);
    expect(stream.sent.map((frame) => frame.kind)).toEqual(["send"]);
  });

  it("refuses writes and offers Report issue only on local/cloud kind conflict", async () => {
    const stream = installTrackedStream({
      autoOpen: true,
      accessPublicationSupported: true,
    });
    renderChatTile();
    await waitForOpenConversation();
    const sendBefore = submitCapture.onSubmitMessage;

    stream.emitAccessChanged(
      { kind: "bot" },
      { kind: "refused", code: "conflict" },
      { kind: "conflict", cloudKind: "agent" },
    );

    expect(screen.getByText(conflictChatNotice("bot"))).not.toBeNull();
    expect(screen.queryByTestId("chat-access-retry")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject({
      code: "chat-access:kind-conflict",
      message: conflictChatNotice("bot"),
    });

    expect(await saveEdit(sendBefore)).toBe(false);
    expect(stream.sent).toEqual([]);
  });
});
