/**
 * A just-sent task's opening preview belongs to the account that sent it, in
 * the window it was sent from. Signing in as another account and back, with
 * the task's tab still open, does not bring it back; the first message's
 * durable record is the sender's and survives.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  handOverComposerFocus,
  takeComposerFocusHandover,
} from "@/lib/composer/composer-focus-handover";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  clearOpeningSends,
  recordOpeningSend,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  initialChatHandoffKey,
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  selectNewTaskHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

const EPIC_ID = "epic-opening-account-switch";
const CHAT_ID = "chat-opening-account-switch";
const ALICE = "user-alice";
const BOB = "user-bob";

function signInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
    signedOutCause: null,
    namedRetirementAccountId: null,
  });
}

function openingOf(userId: string) {
  return selectNewTaskHandoff(
    useInitialChatHandoffStore.getState(),
    EPIC_ID,
    userId,
  );
}

function durableRecordOf(userId: string) {
  return selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
    hostId: null,
    userId,
    epicId: EPIC_ID,
  });
}

describe("a just-sent task's opening preview across an account switch", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useInitialChatHandoffStore.getState().resetForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __getChatSessionRegistryForTests().disposeAll();
    signInAs(ALICE);
  });

  afterEach(() => {
    cleanup();
    clearOpeningSends();
    __getOpenEpicRegistryForTests().disposeAll();
    __getChatSessionRegistryForTests().disposeAll();
    useInitialChatHandoffStore.getState().resetForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useAuthStore.getState().setSignedOutUnclassified();
    window.localStorage.clear();
  });

  it("is gone when the sender signs back in with the task still open, and the durable record survives", () => {
    useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    expect(
      registerInitialChatHandoff({
        hostId: null,
        userId: ALICE,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        content: { type: "doc", content: [] },
        settings: PICKED_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: true,
        messageId: "message-opening-account-switch",
        clientActionId: "action-opening-account-switch",
        createdAt: 1,
      }),
    ).toBe(true);
    expect(openingOf(ALICE)?.chatId).toBe(CHAT_ID);
    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      signInAs(BOB);
    });
    expect(openingOf(BOB)).toBeNull();
    act(() => {
      signInAs(ALICE);
    });

    expect(openingOf(ALICE)).toBeNull();
    expect(durableRecordOf(ALICE)?.chatId).toBe(CHAT_ID);
    expect(durableRecordOf(ALICE)?.status).toBe("pending");
    expect(
      window.localStorage.getItem(
        recordMapStorageKey(
          persistKey(STORE_KEYS.initialChatHandoff),
          initialChatHandoffKey({
            hostId: null,
            userId: ALICE,
            epicId: EPIC_ID,
          }),
        ),
      ),
    ).toContain(CHAT_ID);
    expect(
      useEpicCanvasStore
        .getState()
        .openTabOrder.some(
          (tabId) =>
            useEpicCanvasStore.getState().tabsById[tabId]?.epicId === EPIC_ID,
        ),
    ).toBe(true);
  });

  it("forgets what the outgoing person typed for a chat that is still opening", () => {
    recordOpeningSend({
      sendId: "send-opening-account-switch",
      epicId: EPIC_ID,
      instanceId: "opening-tile",
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      createdAt: 1,
      typed: MESSAGE_CONTENT,
      selection: null,
    });
    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      signInAs(BOB);
    });

    expect(useOpeningSendStore.getState().byChatId).toEqual({});
  });

  it("forgets at sign-out the focus a chat's next box was to take", () => {
    const box = document.createElement("div");
    box.setAttribute("data-restored-chat-composer", CHAT_ID);
    const field = document.createElement("div");
    field.setAttribute("data-composer-editor", "");
    field.tabIndex = 0;
    box.append(field);
    document.body.append(box);
    onTestFinished(() => box.remove());
    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );
    field.focus();
    handOverComposerFocus(CHAT_ID, CHAT_ID);

    act(() => {
      useAuthStore.getState().setSignedOut();
    });

    expect(takeComposerFocusHandover(CHAT_ID)).toBe(false);
  });
});
