import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as manifests from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCourierGroupChatStore } from "@/stores/courier/courier-group-chat-store";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  warmEpic,
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierSkinContext } from "../courier-skin-context";
import { CourierConversationScope } from "../courier-conversation-scope";
import {
  ChatUnreadScope,
  CourierThreadProvider,
} from "../courier-thread-provider";
import { DetailedBotScope } from "../detailed-bot-scope";

// Shaped as an assistant task: only such a task asks who is signed in.
const task = "3f0c6a52-7d1e-8b44-9a60-2c5e8f7b1d03";
const chat = "chat-view";
const host = "host-view";

function session() {
  warmEpic(task, [
    chatProjection(chat, { title: "Example", hostId: host, chatKind: "bot" }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(task);
  if (!handle) throw new Error("Expected a warm task");
  handleHostIds.set(handle, host);
  return handle;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  coolAllEpics();
});

it("subscribes to bot and host facts only while the conversation is active", () => {
  const handle = session();
  const epic = vi.spyOn(handle.store, "subscribe");
  const manifest = vi.spyOn(manifests, "subscribeNegotiatedManifests");
  const auth = vi.spyOn(useAuthStore, "subscribe");
  const view = (enabled: boolean) => (
    <EpicSessionContext value={handle}>
      <CourierConversationScope
        enabled={enabled}
        taskId={task}
        chatId={chat}
        sessionHostId={host}
        messageInput
        loaded
        messages={[]}
        transcriptWindow={null}
      >
        <div />
      </CourierConversationScope>
    </EpicSessionContext>
  );
  const ui = render(view(false));
  expect(epic).not.toHaveBeenCalled();
  expect(manifest).not.toHaveBeenCalled();
  expect(auth).not.toHaveBeenCalled();
  ui.rerender(view(true));
  expect(epic).toHaveBeenCalled();
  expect(manifest).toHaveBeenCalledTimes(1);
  expect(auth).toHaveBeenCalledTimes(1);
  ui.rerender(view(false));
  ui.rerender(view(true));
  expect(manifest).toHaveBeenCalledTimes(2);
  expect(auth).toHaveBeenCalledTimes(2);
});

it("reads the Detailed quote bot only in Detailed", () => {
  const handle = session();
  const epic = vi.spyOn(handle.store, "subscribe");
  const view = (focused: boolean) => (
    <EpicSessionContext value={handle}>
      <CourierSkinContext value={focused}>
        <DetailedBotScope chatId={chat}>
          <div />
        </DetailedBotScope>
      </CourierSkinContext>
    </EpicSessionContext>
  );
  const ui = render(view(true));
  expect(epic).not.toHaveBeenCalled();
  ui.rerender(view(false));
  expect(epic).toHaveBeenCalledTimes(1);
  ui.rerender(view(true));
  ui.rerender(view(false));
  expect(epic).toHaveBeenCalledTimes(2);
});

it("does not keep group and profile listeners for disabled thread marks", () => {
  const group = vi.spyOn(useCourierGroupChatStore, "subscribe");
  const profile = vi.spyOn(useAuthStore, "subscribe");
  const view = (enabled: boolean) => (
    <ChatUnreadScope chatId={chat} bot>
      <CourierThreadProvider enabled={enabled} chatId={chat} rows={[]}>
        <div />
      </CourierThreadProvider>
    </ChatUnreadScope>
  );
  const ui = render(view(false));
  expect(group).not.toHaveBeenCalled();
  expect(profile).not.toHaveBeenCalled();
  ui.rerender(view(true));
  expect(group).toHaveBeenCalledTimes(1);
  expect(profile).toHaveBeenCalledTimes(1);
  ui.rerender(view(false));
  ui.rerender(view(true));
  expect(group).toHaveBeenCalledTimes(2);
  expect(profile).toHaveBeenCalledTimes(2);
});
