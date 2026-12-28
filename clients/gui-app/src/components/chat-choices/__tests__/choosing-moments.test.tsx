import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import type {
  MigrationChatChoicesRequest,
  MigrationChatChoicesResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  choosingChats,
  choosingLine,
  keepsChoices,
  openChoosingTask,
  openList,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-moments-binding",
  client: { subscribeAvailabilityRecovered: () => () => undefined },
  pin: () => undefined,
  unpin: () => undefined,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientBindingFor: () => binding,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/host/stream-auth-revalidator", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-auth-revalidator")
  >()),
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("shows in-a-moment until the first answer, then enables choices", async () => {
  let resolveRead = (_answer: MigrationChatChoicesResponse): void => {
    throw new Error("the first choices answer was not held");
  };
  const answer = (request: MigrationChatChoicesRequest) =>
    request.kind === "read"
      ? new Promise<MigrationChatChoicesResponse>((resolve) => {
          resolveRead = resolve;
        })
      : Promise.resolve(choicesAnswer("m2", [], true));
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: answer,
  });
  expect(choosingLine()).toContain("You can change chats in a moment");
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "You can already make any chat a bot, a thread or a worker.",
  );
  expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull();
  act(() => resolveRead(choicesAnswer("m1", [], true)));
  await screen.findByRole("button", { name: "Change to… Load test" });
  expect(choosingLine()).toContain("Press Change to… on a chat");
  expect(screen.getByRole("dialog").textContent).toContain(
    "You can already make any chat a bot, a thread or a worker.",
  );
  expect(task.chatChoiceRequests().some(({ kind }) => kind === "save")).toBe(
    false,
  );
});

it("uses the wait line when choices close or no chat can be chosen", async () => {
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: () => Promise.resolve(choicesAnswer("m1", [], false)),
  });
  await waitFor(() =>
    expect(choosingLine()).toContain("You can change chats in a moment"),
  );
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "You can already make any chat a bot, a thread or a worker.",
  );
  expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull();

  cleanup();
  useChatChoicesStore.setState({ tasks: new Map() });
  await openChoosingTask({
    chats: choosingChats().map((chat) => ({ ...chat, canChoose: false })),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await screen.findAllByText("Plan the Stripe move", { exact: true });
  expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull();
  expect(choosingLine()).toBe("");
});

it("keeps a non-choosable bot in other lists but excludes an archived bot", async () => {
  const chats = choosingChats();
  const adjusted = chats.map((chat) =>
    chat.chatId === "refund" ? { ...chat, canChoose: false } : chat,
  );
  adjusted.push({
    ...chats[7],
    chatId: "archived-bot",
    title: "Archived bot",
    archived: true,
  });
  await openChoosingTask({
    chats: adjusted,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await screen.findAllByText("Plan the Stripe move", { exact: true });
  expect(
    screen.queryByRole("button", { name: "Change to… Refund edge cases" }),
  ).toBeNull();
  const list = await openList("Load test");
  expect(list.textContent).toContain("Refund edge cases");
  expect(list.textContent).not.toContain("Archived bot");
});
