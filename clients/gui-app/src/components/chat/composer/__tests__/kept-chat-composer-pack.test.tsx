import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatComposerSubmitInput } from "../chat-composer";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { editorOf, typeInto } from "./composer-editor-dom-support";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/query-client";
import {
  chatsSettled,
  keptChat,
  renderKeptChats,
  resetKeptChats,
} from "./kept-chats-fixture";
import { keptChatsHost } from "./kept-chats-host";

const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.phone,
  useIsMobileViewportWhen: (enabled: boolean) => enabled && viewport.phone,
  isMobileViewport: () => viewport.phone,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => keptChatsHost.client,
}));

const FIRST = keptChat("first");
const SECOND = keptChat("second");
function chat(name: string) {
  return within(screen.getByRole("region", { name, hidden: true }));
}

beforeEach(resetKeptChats);
afterEach(cleanup);

describe("a kept chat's saved model across reconnects and pack changes", () => {
  it.each([
    ["Send", false, false],
    ["Queue", true, false],
    ["Steer", true, true],
    ["phone Send", false, false],
    ["phone Queue", true, false],
  ] as const)(
    "keeps %s on a clean Pi reconnect with delayed lists",
    async (action, turnRunning, steer) => {
      viewport.phone = action.startsWith("phone");
      const old = useSettingsStore.getState().steerOnModEnterEnabled;
      useSettingsStore.setState({ steerOnModEnterEnabled: true });
      const send = vi.fn((_message: ChatComposerSubmitInput) => true);
      const current = { ...FIRST, turnRunning, send };
      const providers = Promise.withResolvers<void>();
      const models = Promise.withResolvers<void>();
      try {
        keptChatsHost.installedPi("1");
        const chats = renderKeptChats([current], current);
        chats.saveProvider(current, "pi");
        await chatsSettled();
        const editor = await chat(current.chatId).findByTestId(
          "composer-editor",
        );
        await waitFor(() => expect(editorOf(editor).isInitialized).toBe(true));
        const press = async (count: number) => {
          typeInto(editor, "hello");
          if (viewport.phone || !turnRunning) {
            const button = await chat(current.chatId).findByRole("button", {
              name: turnRunning ? "Queue" : "Send",
              hidden: true,
            });
            expect(button.matches(":disabled, [aria-disabled=true]")).toBe(
              false,
            );
            if (viewport.phone) fireEvent.click(button);
          }
          if (!viewport.phone)
            fireEvent.keyDown(editor, { key: "Enter", ctrlKey: steer });
          await waitFor(() => expect(send).toHaveBeenCalledTimes(count));
          expect(send.mock.calls[count - 1][0].settings.harnessId).toBe("pi");
          expect(send).toHaveBeenLastCalledWith(
            expect.objectContaining({
              deliveryPolicy: steer ? "after_safe_point" : "auto",
            }),
          );
        };
        keptChatsHost.takeReads();
        keptChatsHost.holdLists(providers.promise, models.promise);
        act(() => keptChatsHost.recover());
        await press(1);
        providers.resolve();
        await waitFor(() =>
          expect(
            keptChatsHost
              .takeReads()
              .some(
                (r) => r.method === "agent.gui.listModels" && r.names === "pi",
              ),
          ).toBe(true),
        );
        await press(2);
        // The transport has exhausted its attempts. Surface the failed read
        // immediately instead of spending a second on a query retry.
        models.reject(
          new RetryableTransportError({
            code: "RPC_ERROR",
            message: "model refresh unavailable",
            requestId: "model-refresh",
            method: "agent.gui.listModels",
            fatalDetails: null,
            replaySafetyFromKey: false,
          }),
        );
        await waitFor(() =>
          expect(
            queryClient
              .getQueryCache()
              .findAll()
              .some(
                (q) =>
                  q.queryKey.includes("agent.gui.listModels") &&
                  q.state.status === "error",
              ),
          ).toBe(true),
        );
        await press(3);
      } finally {
        viewport.phone = false;
        providers.resolve();
        models.resolve();
        useSettingsStore.setState({ steerOnModEnterEnabled: old });
      }
    },
  );
  it("blocks a changed Pi version until that version's model list answers", async () => {
    const send = vi.fn(() => true);
    const current = { ...FIRST, send };
    const models = Promise.withResolvers<void>();
    keptChatsHost.installedPi("1");
    const chats = renderKeptChats([current], current);
    chats.saveProvider(current, "pi");
    await chatsSettled();
    const editor = await chat(current.chatId).findByTestId("composer-editor");
    await waitFor(() => expect(editorOf(editor).isInitialized).toBe(true));
    keptChatsHost.takeReads();
    keptChatsHost.installedPi("2");
    keptChatsHost.holdLists(null, models.promise);
    act(() => keptChatsHost.endTurn(50));
    await waitFor(() =>
      expect(
        keptChatsHost
          .takeReads()
          .some((r) => r.method === "agent.gui.listModels" && r.names === "pi"),
      ).toBe(true),
    );
    typeInto(editor, "still here");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
    models.resolve();
    await chatsSettled();
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });
  it("keeps the line 1 upgrade check when /btw switches to the default line and back", async () => {
    const send = vi.fn(() => true);
    const current = { ...FIRST, line: 1 as const, send };
    const models = Promise.withResolvers<void>();
    keptChatsHost.lineOne("1.0.0");
    const chats = renderKeptChats([current], current);
    chats.saveProvider(current, "opencode");
    await chatsSettled();
    const editor = await chat(current.chatId).findByTestId("composer-editor");
    await waitFor(() => expect(editorOf(editor).isInitialized).toBe(true));
    const lineRead = () =>
      keptChatsHost
        .takeReads()
        .filter((r) => r.method === "line")
        .map((r) => r.names);
    expect(lineRead()).toContain("1");
    keptChatsHost.lineOne("1.1.0");
    keptChatsHost.holdLists(null, models.promise);
    act(() => keptChatsHost.endTurn(50));
    await waitFor(() => expect(lineRead()).toContain("1"));
    typeInto(editor, "/btw question");
    await waitFor(() => expect(lineRead()).toContain("undefined"));
    act(() => {
      editorOf(editor).commands.setContent("<p>question</p>");
    });
    await waitFor(() => expect(lineRead()).toContain("1"));
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
    models.resolve();
    await chatsSettled();
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });
  it("holds the saved model on screen when a restored chat and its neighbour share a pending pack", async () => {
    keptChatsHost.installPi();
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    chats.saveProvider(FIRST, "pi");
    await chat(FIRST.chatId).findByRole("button", {
      name: /Preparing/,
      hidden: true,
    });
    chats.saveProvider(SECOND, "pi");
    chats.showSplit(SECOND, FIRST);
    await chatsSettled();
    for (const current of [FIRST, SECOND]) {
      const pick = await chat(current.chatId).findByRole("button", {
        name: /Preparing/,
        hidden: true,
      });
      expect(pick.querySelector("svg.animate-spin")).not.toBeNull();
    }
  });
});
