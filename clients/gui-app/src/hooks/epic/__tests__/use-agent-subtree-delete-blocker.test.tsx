import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useAgentSubtreeDeleteBlocker } from "@/hooks/epic/use-agent-subtree-delete-blocker";
import {
  mountLiveSurface,
  readyHost,
} from "@/lib/chats/__tests__/mounted-surface-fixtures";
import { readMountedChatTileBinding } from "@/lib/chats/chat-tile-surface-owner";
import { PRESTART_SETTINGS } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAuthStore.setState({ status: "signed-out", profile: null });
});

it("blocks deletion on a bound pane's local send before task activity arrives", () => {
  const epicId = "task";
  const chatId = "worker";
  const hostId = "host-a";
  const instanceId = "pane";
  const userId = "owner";
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: "owner@example.com" },
  });
  readyHost(hostId);
  const chat = chatProjection(chatId, {
    chatKind: "agent",
    title: "Worker",
    userId,
    hostId,
  });
  warmEpic(epicId, [chat]);
  const task = getOpenEpicRegistry().peek(epicId);
  if (task === null) throw new Error("Missing task");
  const ids = [chatId];
  task.store.setState({
    chatRecordListAuthoritative: true,
    tree: {
      rootIds: ids,
      childrenByParent: {},
      nodeById: { [chatId]: { ...chat, type: "chat", status: null } },
    },
  });
  const { result } = renderHook(() => useAgentSubtreeDeleteBlocker(ids), {
    wrapper: ({ children }) => (
      <EpicSessionContext value={task}>{children}</EpicSessionContext>
    ),
  });
  expect(result.current).toBeNull();

  const pane = mountLiveSurface({
    epicId,
    chatId,
    hostId,
    instanceId,
    ownerTag: userId,
    shownOwnerUserId: userId,
    viewerUserId: userId,
    opening: {
      hostId,
      instanceId,
      ownerUserId: userId,
      expectationToken: null,
      permits: () => true,
      canAct: () => true,
    },
  });
  const binding = readMountedChatTileBinding(instanceId);
  if (binding === null) throw new Error("Missing chat pane");
  expect(getChatSessionRegistry().peek(epicId, chatId, hostId)).toBeNull();
  act(() => {
    binding.handle.store.setState({
      pendingTurn: {
        messageId: "local",
        sentAt: 1,
        settings: PRESTART_SETTINGS,
      },
    });
  });
  expect(result.current).toBe("“Worker” is working. Stop it first.");
  pane.unmount();
  expect(result.current).toBeNull();
});
