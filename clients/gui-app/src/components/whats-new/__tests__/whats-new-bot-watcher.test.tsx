import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { create } from "zustand";
import { WhatsNewBotWatcher } from "@/components/whats-new/whats-new-bot-watcher";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  giveWhatsNewBotToTask,
  takeWhatsNewBot,
  useWhatsNewProgressStore,
} from "@/stores/onboarding/whats-new-progress-store";

interface Chats {
  readonly chats: { readonly byId: Readonly<Record<string, object>> };
}

const { rename, setAppearance } = vi.hoisted(() => ({
  rename: vi.fn<(input: object) => void>(),
  setAppearance: vi.fn<(input: object) => void>(),
}));
const useTask = create<Chats>(() => ({ chats: { byId: {} } }));

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (selector: (state: Chats) => boolean) => useTask(selector),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicRenameChat: () => ({ mutate: rename }),
}));
vi.mock("@/hooks/epic/use-epic-set-chat-appearance-mutation", () => ({
  useEpicSetChatAppearance: () => ({ mutate: setAppearance }),
}));

const TASK = { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" };

const showChat = (): void => {
  act(() => useTask.setState({ chats: { byId: { "chat-1": {} } } }));
};

const signIn = (userId: string): void => {
  act(() =>
    useAuthStore
      .getState()
      .setSignedIn(
        { userId, userName: userId, email: `${userId}@example.com` },
        { userId, username: userId },
        [],
      ),
  );
};

beforeEach(() => {
  signIn("user-1");
  window.localStorage.clear();
  rename.mockClear();
  setAppearance.mockClear();
  useTask.setState({ chats: { byId: {} } });
  useWhatsNewProgressStore.setState(useWhatsNewProgressStore.getInitialState());
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

it("dresses the new task's chat once, when the task holds it", () => {
  takeWhatsNewBot("user-1");
  giveWhatsNewBotToTask("user-1", TASK);
  const { bot } = useWhatsNewProgressStore.getState().progress;
  render(
    <>
      <WhatsNewBotWatcher epicId="epic-1" />
      <WhatsNewBotWatcher epicId="epic-1" />
    </>,
  );
  expect(rename).not.toHaveBeenCalled();
  showChat();
  expect(rename.mock.calls).toEqual([[{ ...TASK, title: bot.name }]]);
  expect(setAppearance.mock.calls).toEqual([
    [{ ...TASK, appearance: bot.look }],
  ]);
});

it("leaves every other task's chats alone", () => {
  takeWhatsNewBot("user-1");
  giveWhatsNewBotToTask("user-1", { ...TASK, epicId: "epic-2" });
  render(<WhatsNewBotWatcher epicId="epic-1" />);
  showChat();
  expect(rename).not.toHaveBeenCalled();
  expect(setAppearance).not.toHaveBeenCalled();
});

it("leaves the task alone while another account has it open", () => {
  takeWhatsNewBot("user-1");
  giveWhatsNewBotToTask("user-1", TASK);
  signIn("user-2");
  render(<WhatsNewBotWatcher epicId="epic-1" />);
  showChat();
  expect(rename).not.toHaveBeenCalled();

  signIn("user-1");
  expect(rename).toHaveBeenCalledTimes(1);
});
