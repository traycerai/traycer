import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import {
  choosingChats,
  keepsChoices,
  openList,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-list-binding",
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

it("offers only eligible bots, opens at the suggested place, and ticks the choice the chat will be", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const list = await openList("Load test");
  expect(
    screen.getByRole("dialog", { name: /Change Load test to/ }).textContent,
  ).toContain("Change Load test to");
  expect(
    within(list)
      .getByRole("option", { name: "A bot of its own" })
      .getAttribute("data-checked"),
  ).toBe("true");
  const workerTab = within(list).getByRole("tab", { name: "A worker of" });
  expect(workerTab.getAttribute("aria-selected")).toBe("true");
  const entries = within(list)
    .getAllByRole("option")
    .map(({ textContent }) => textContent);
  expect(entries).toContain("Plan the Stripe move");
  expect(entries).toContain("Checkout page redesign");
  expect(entries).not.toContain("Load test");
  expect(entries).not.toContain("BTW - what is an idempotency key");
  fireEvent.mouseDown(within(list).getByRole("tab", { name: "A thread of" }));
  fireEvent.click(
    within(list).getByRole("option", { name: "Checkout page redesign" }),
  );
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(1),
  );
  expect(
    task.chatChoiceRequests().find(({ kind }) => kind === "save"),
  ).toMatchObject({
    choices: [
      { chatId: "load", place: { kind: "thread", botChatId: "checkout" } },
    ],
  });
  expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull();
});

it("shows the grey chat's choice and takes it back with a save that omits it", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({
      initial: [{ chatId: "idempotency", place: { kind: "bot" } }],
    }),
  });
  await openList("BTW - what is an idempotency key");
  expect(screen.getByText("This is your choice.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Take it back" }));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(1),
  );
  const save = task.chatChoiceRequests().find(({ kind }) => kind === "save");
  expect(save).toMatchObject({ kind: "save", choices: [] });
  await openList("BTW - what is an idempotency key");
  expect(
    screen.getByText(
      "It is not known yet what this chat becomes. You can choose now.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Take it back" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("does not save when the already ticked option is pressed again", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({
      initial: [{ chatId: "load", place: { kind: "bot" } }],
    }),
  });
  const list = await openList("Load test");
  const ownBot = within(list).getByRole("option", { name: "A bot of its own" });
  expect(ownBot.getAttribute("data-checked")).toBe("true");
  fireEvent.click(ownBot);
  expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);
});

it("shows the unknown note only under the grey chat's list", async () => {
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const greyList = await openList("BTW - what is an idempotency key");
  expect(
    screen.getByText(
      "It is not known yet what this chat becomes. You can choose now.",
    ),
  ).toBeTruthy();
  fireEvent.keyDown(greyList, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull(),
  );
  await openList("Load test");
  expect(
    screen.queryByText(
      "It is not known yet what this chat becomes. You can choose now.",
    ),
  ).toBeNull();
});

it("offers only its own bot when the only available bot is archived", async () => {
  const chats = choosingChats().filter(
    (chat) => chat.chatId === "stripe" || chat.chatId === "idempotency",
  );
  const archived = chats[0];
  const task = await openChoosingTask({
    chats: [
      { ...archived, archived: true },
      { ...chats[1], role: null, parentChatId: "stripe" },
    ],
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const list = await openList("BTW - what is an idempotency key");
  expect(within(list).getAllByRole("option")).toHaveLength(1);
  expect(
    within(list).getByRole("option", { name: "A bot of its own" }),
  ).toBeTruthy();
  expect(within(list).queryByRole("tab", { name: "A worker of" })).toBeNull();
  expect(within(list).queryByRole("tab", { name: "A thread of" })).toBeNull();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);
});

it("adds search only with nine eligible bots and filters the list by the typed name", async () => {
  const chats: ChatDuringMigration[] = Array.from(
    { length: 9 },
    (_, index) => ({
      chatId: `bot-${String(index)}`,
      title: `Bot ${String(index)}`,
      parentChatId: null,
      createdAt: index,
      archived: false,
      role: { kind: "bot" },
      canChoose: true,
    }),
  );
  const target = choosingChats()[1];
  const task = await openChoosingTask({
    chats: [target, ...chats],
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const list = await openList("Webhook handler");
  const search = within(list).getByPlaceholderText("Find a bot");
  fireEvent.change(search, { target: { value: "Bot 8" } });
  expect(
    within(list)
      .getAllByRole("option")
      .map(({ textContent }) => textContent),
  ).toContain("Bot 8");
  expect(within(list).queryByText("Bot 7")).toBeNull();
  fireEvent.keyDown(search, { key: "Enter" });
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(1),
  );
  expect(
    task.chatChoiceRequests().find(({ kind }) => kind === "save"),
  ).toMatchObject({
    choices: [
      { chatId: "webhook", place: { kind: "agent", botChatId: "bot-8" } },
    ],
  });
});

it("does not add search for eight bots and reports an empty search", async () => {
  const chats: ChatDuringMigration[] = Array.from(
    { length: 8 },
    (_, index) => ({
      chatId: `bot-${String(index)}`,
      title: `Bot ${String(index)}`,
      parentChatId: null,
      createdAt: index,
      archived: false,
      role: { kind: "bot" },
      canChoose: true,
    }),
  );
  const target = choosingChats()[1];
  const task = await openChoosingTask({
    chats: [target, ...chats],
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const list = await openList("Webhook handler");
  expect(within(list).queryByPlaceholderText("Find a bot")).toBeNull();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(0);
});

it("reports an empty search when nine bots are eligible", async () => {
  const bots: ChatDuringMigration[] = Array.from({ length: 9 }, (_, index) => ({
    chatId: `search-bot-${String(index)}`,
    title: `Search bot ${String(index)}`,
    parentChatId: null,
    createdAt: index,
    archived: false,
    role: { kind: "bot" },
    canChoose: true,
  }));
  const target = choosingChats()[1];
  const searchedTask = await openChoosingTask({
    chats: [target, ...bots],
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const searched = await openList("Webhook handler");
  const search = within(searched).getByPlaceholderText("Find a bot");
  fireEvent.change(search, { target: { value: "no matching bot" } });
  expect(within(searched).getByText("No bots found.")).toBeTruthy();
  expect(
    searchedTask.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(0);
});
