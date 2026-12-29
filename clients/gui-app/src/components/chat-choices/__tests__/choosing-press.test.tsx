import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  choosingChats,
  choose,
  choosingLine,
  keepsChoices,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import type {
  MigrationChatChoicesRequest,
  MigrationChatChoicesResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-press-binding",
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

function sideRows(side: "Before" | "After"): HTMLElement[] {
  return screen
    .queryAllByRole("group", { name: side })
    .flatMap((group) => within(group).getAllByRole("button"));
}

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("sends the exact chosen place, draws it under After, keeps Before, and can undo", async () => {
  const chats = choosingChats();
  const beforeNames = chats.map(({ title }) => title);
  const task = await openChoosingTask({
    chats,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", undefined);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy(),
  );
  expect(choosingLine()).toContain("Load test will be a worker");
  expect(choosingLine()).toContain("Undo");
  expect(sideRows("Before").map(({ textContent }) => textContent)).toEqual(
    beforeNames,
  );
  expect(
    screen
      .getAllByRole("group", { name: "After" })
      .some((group) =>
        within(group).queryByText("Will work for Checkout page redesign"),
      ),
  ).toBe(true);
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([
    {
      kind: "save",
      epicId: task.epicId,
      mark: "m1",
      choices: [
        { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
      ],
    },
  ]);
  expect(screen.getByRole("dialog").textContent).toContain(
    "Your change is applied at the end.",
  );

  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(choosingLine()).toContain("Press Change to… on a chat"),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([
    {
      kind: "save",
      epicId: task.epicId,
      mark: "m1",
      choices: [
        { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
      ],
    },
    { kind: "save", epicId: task.epicId, mark: "m2", choices: [] },
  ]);
});

it("keeps earlier choice when a later choice is undone and counts the kept choices", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", undefined);
  await screen.findByRole("button", { name: "Undo" });
  await choose("Refund edge cases", "Checkout page redesign", undefined);
  await waitFor(() =>
    expect(choosingLine()).toContain("Refund edge cases will be a worker"),
  );
  expect(screen.getByRole("dialog").textContent).toContain(
    "Your 2 changes are applied at the end.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(3),
  );
  const saves = task
    .chatChoiceRequests()
    .filter((request) => request.kind === "save");
  expect(saves[2]).toMatchObject({
    mark: "m3",
    choices: [
      { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
    ],
  });
});

it("keeps the old row while a save is unanswered and disables other presses", async () => {
  let saveCount = 0;
  let resolveSave = (_answer: MigrationChatChoicesResponse): void => {
    throw new Error("the second save answer was not held");
  };
  let current: MigrationChatChoicesResponse = choicesAnswer("m1", [], true);
  const computer = (
    request: MigrationChatChoicesRequest,
  ): Promise<MigrationChatChoicesResponse> => {
    if (request.kind === "read") return Promise.resolve(current);
    saveCount += 1;
    if (saveCount === 1) {
      current = choicesAnswer(
        "m2",
        request.choices.map((choice) => ({
          ...choice,
          parentChatId:
            choice.place.kind === "bot" ? null : choice.place.botChatId,
          status: "waiting",
        })),
        true,
      );
      return Promise.resolve(current);
    }
    return new Promise<MigrationChatChoicesResponse>((resolve) => {
      resolveSave = resolve;
    });
  };
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: computer,
  });
  await choose("Load test", "Checkout page redesign", undefined);
  await screen.findByRole("button", { name: "Undo" });
  await choose("Refund edge cases", "Checkout page redesign", undefined);
  await waitFor(() => expect(screen.getByText("Changing")).toBeTruthy());
  expect(screen.getByText("Changing")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Change to… Plan the Stripe move" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(choosingLine()).toContain("Load test will be a worker");
  act(() =>
    resolveSave(
      choicesAnswer(
        "m3",
        [
          {
            chatId: "load",
            place: { kind: "agent", botChatId: "checkout" },
            parentChatId: "checkout",
            status: "waiting",
          },
          {
            chatId: "refund",
            place: { kind: "agent", botChatId: "checkout" },
            parentChatId: "checkout",
            status: "waiting",
          },
        ],
        true,
      ),
    ),
  );
  await waitFor(() =>
    expect(choosingLine()).toContain("Refund edge cases will be a worker"),
  );
  expect(
    screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled"),
  ).toBe(false);
  expect(
    screen
      .getByRole("button", { name: "Change to… Plan the Stripe move" })
      .hasAttribute("disabled"),
  ).toBe(false);
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(2);
});
