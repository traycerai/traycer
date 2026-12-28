import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import type { MigrationChatChoicesRequest } from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  choose,
  choosingChats,
  choosingLine,
  keepsChoices,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-places-binding",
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

interface PlaceCase {
  readonly chatId: string;
  readonly chatName: string;
  readonly optionName: string;
  readonly tab: "A worker of" | "A thread of" | undefined;
  readonly place: ChatChoicePlace;
  readonly words: string;
  readonly openGroups: readonly string[];
}

const places: readonly PlaceCase[] = [
  {
    chatId: "webhook",
    chatName: "Webhook handler",
    optionName: "A bot of its own",
    tab: undefined,
    place: { kind: "bot" },
    words: "Webhook handler will be a bot",
    openGroups: ["Plan the Stripe move"],
  },
  {
    chatId: "webhook",
    chatName: "Webhook handler",
    optionName: "Plan the Stripe move",
    tab: "A thread of",
    place: { kind: "thread", botChatId: "stripe" },
    words: "Webhook handler will be a thread",
    openGroups: ["Plan the Stripe move"],
  },
  {
    chatId: "webhook",
    chatName: "Webhook handler",
    optionName: "Checkout page redesign",
    tab: "A worker of",
    place: { kind: "agent", botChatId: "checkout" },
    words: "Webhook handler will work for Checkout page redesign",
    openGroups: ["Plan the Stripe move"],
  },
  {
    chatId: "tests",
    chatName: "Webhook tests",
    optionName: "A bot of its own",
    tab: undefined,
    place: { kind: "bot" },
    words: "Webhook tests will be a bot",
    openGroups: ["Plan the Stripe move", "Webhook handler"],
  },
  {
    chatId: "idempotency",
    chatName: "BTW - what is an idempotency key",
    optionName: "Checkout page redesign",
    tab: "A worker of",
    place: { kind: "agent", botChatId: "checkout" },
    words: "BTW - what is an idempotency key will be a worker",
    openGroups: ["Plan the Stripe move"],
  },
  {
    chatId: "load",
    chatName: "Load test",
    optionName: "Checkout page redesign",
    tab: "A thread of",
    place: { kind: "thread", botChatId: "checkout" },
    words: "Load test will be a thread",
    openGroups: [],
  },
];

function openWorkerGroup(name: string): void {
  const group = screen
    .getAllByRole("group", { name: "After" })
    .find((candidate) => candidate.textContent.trim().startsWith(name));
  if (group === undefined && name === "Webhook handler") {
    fireEvent.click(screen.getByRole("button", { name: /1 worker/ }));
    return;
  }
  if (group === undefined) throw new Error(`${name} was not drawn under After`);
  fireEvent.click(within(group).getByRole("button", { name: /workers/ }));
}

it.each(places)("saves $chatName at the chosen place", async (choice) => {
  const chats = choosingChats();
  const before = chats.map(({ title }) => title);
  const task = await openChoosingTask({
    chats,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  for (const group of choice.openGroups) openWorkerGroup(group);
  await choose(choice.chatName, choice.optionName, choice.tab);
  await screen.findByRole("button", { name: "Undo" });
  expect(choosingLine()).toContain(choice.words);
  const beforeText = screen
    .getAllByRole("group", { name: "Before" })
    .map(({ textContent }) => textContent.replace(/Change to…/g, ""))
    .join("");
  const titlePositions = before.map((title) => beforeText.indexOf(title));
  expect(titlePositions.every((position) => position >= 0)).toBe(true);
  expect(titlePositions).toEqual(
    [...titlePositions].sort((one, two) => one - two),
  );
  const saves = task
    .chatChoiceRequests()
    .filter(
      (
        request,
      ): request is Extract<MigrationChatChoicesRequest, { kind: "save" }> =>
        request.kind === "save",
    );
  expect(saves).toEqual([
    {
      kind: "save",
      epicId: task.epicId,
      mark: "m1",
      choices: [{ chatId: choice.chatId, place: choice.place }],
    },
  ]);
});

it("removes a choice when Webhook handler returns to its suggested worker place", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Webhook handler", "A bot of its own", undefined);
  await screen.findByRole("button", { name: "Undo" });
  await choose("Webhook handler", "Plan the Stripe move", "A worker of");
  await waitFor(() =>
    expect(choosingLine()).toContain("Webhook handler stays a worker"),
  );
  const saves = task.chatChoiceRequests().filter(({ kind }) => kind === "save");
  expect(saves).toHaveLength(2);
  expect(saves[1]).toMatchObject({ mark: "m2", choices: [] });
});
