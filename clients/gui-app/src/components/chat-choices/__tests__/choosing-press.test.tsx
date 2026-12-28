import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  choosingChats,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";
import type {
  MigrationChatChoicesRequest,
  MigrationChatChoicesResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";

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

function createComputer() {
  let mark = 1;
  let current: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
  }[] = [];
  return (request: MigrationChatChoicesRequest) => {
    if (request.kind === "save" && request.mark === `m${String(mark)}`) {
      current = request.choices;
      mark += 1;
    }
    return Promise.resolve(
      choicesAnswer(
        `m${String(mark)}`,
        current.map(({ chatId, place }) => ({
          chatId,
          place,
          parentChatId: place.kind === "bot" ? null : place.botChatId,
          status: "waiting" as const,
        })),
        true,
      ),
    );
  };
}

async function chooseWorkerOfCheckout(chatId: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: `Change to… ${chatId}` }),
  );
  const list = await screen.findByRole("listbox", { name: "Change to" });
  fireEvent.click(
    within(list).getByRole("option", { name: "Checkout page redesign" }),
  );
}

function choosingLine(): string {
  return (
    screen
      .getAllByRole("status")
      .map(({ textContent }) => textContent)
      .find((text) => text.length > 0) ?? ""
  );
}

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
    chatChoicesAnswer: createComputer(),
  });
  await chooseWorkerOfCheckout("Load test");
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
    chatChoicesAnswer: createComputer(),
  });
  await chooseWorkerOfCheckout("Load test");
  await screen.findByRole("button", { name: "Undo" });
  await chooseWorkerOfCheckout("Refund edge cases");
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
  let resolveSave = (_answer: MigrationChatChoicesResponse): void => {
    throw new Error("save answer was not held");
  };
  const computer = (
    request: MigrationChatChoicesRequest,
  ): Promise<MigrationChatChoicesResponse> => {
    if (request.kind === "save")
      return new Promise<MigrationChatChoicesResponse>((resolve) => {
        resolveSave = resolve;
      });
    return Promise.resolve(choicesAnswer("m1", [], true));
  };
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: computer,
  });
  await chooseWorkerOfCheckout("Load test");
  await waitFor(() => expect(screen.getByText("Changing")).toBeTruthy());
  expect(screen.getByText("Changing")).toBeTruthy();
  const otherChange = screen.getByRole("button", {
    name: /Change to… Refund edge cases/,
  });
  expect(otherChange.hasAttribute("disabled")).toBe(true);
  act(() =>
    resolveSave(
      choicesAnswer(
        "m2",
        [
          {
            chatId: "load",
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
    expect(choosingLine()).toContain("Load test will be a worker"),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(1);
});
