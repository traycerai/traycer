import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MigrationChatChoicesRequest,
  MigrationChatChoicesResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  choose,
  choosingChats,
  choosingLine,
  keepsChoices,
  openList,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const { binding, listeners } = vi.hoisted(() => {
  const listeners = new Set<(kind: "reconnect") => void>();
  return {
    listeners,
    binding: {
      transportKey: "choosing-conflicts-binding",
      client: {
        subscribeAvailabilityRecovered: (
          listener: (kind: "reconnect") => void,
        ) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      pin: () => undefined,
      unpin: () => undefined,
    },
  };
});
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
  useHostDirectoryEntry: () => mockLocalHostEntry,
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
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  vi.useRealTimers();
  listeners.clear();
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("retries with the newer mark and keeps the other device's choice", async () => {
  let saveCount = 0;
  const computer = (request: MigrationChatChoicesRequest) => {
    if (request.kind === "read")
      return Promise.resolve(choicesAnswer("m1", [], true));
    saveCount += 1;
    if (saveCount === 1)
      return Promise.resolve(
        choicesAnswer(
          "m2",
          [
            {
              chatId: "refund",
              place: { kind: "agent", botChatId: "checkout" },
              parentChatId: "checkout",
              status: "waiting",
            },
          ],
          true,
        ),
      );
    return Promise.resolve(
      choicesAnswer(
        "m3",
        [
          ...request.choices.map((choice) => ({
            ...choice,
            parentChatId:
              choice.place.kind === "bot" ? null : choice.place.botChatId,
            status: "waiting" as const,
          })),
        ],
        true,
      ),
    );
  };
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: computer,
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await screen.findByText("Couldn't change: it was changed somewhere else");
  await screen.findByRole("button", { name: "Try again: Load test" });
  fireEvent.click(screen.getByRole("button", { name: "Try again: Load test" }));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save")[1],
  ).toMatchObject({
    mark: "m2",
    choices: [
      { chatId: "refund", place: { kind: "agent", botChatId: "checkout" } },
      { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
    ],
  });
  expect(choosingLine()).toContain("Load test will be a worker");
});

it("refuses a save that arrives after choices closed without a retry", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request) =>
      Promise.resolve(
        request.kind === "read"
          ? choicesAnswer("m1", [], true)
          : choicesAnswer("m2", [], false),
      ),
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await screen.findByText("Couldn't change", { exact: true });
  expect(screen.queryByText(/Try again/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(1);
});

it("retries a lost save and offers Try again after thirty seconds", async () => {
  let failSaves = true;
  let mark = 1;
  let current: MigrationChatChoicesResponse = choicesAnswer("m1", [], true);
  const computer = (request: MigrationChatChoicesRequest) => {
    if (request.kind === "read") return Promise.resolve(current);
    if (failSaves) return Promise.reject(new Error("lost"));
    mark += 1;
    current = choicesAnswer(
      `m${String(mark)}`,
      request.choices.map((choice) => ({
        ...choice,
        parentChatId:
          choice.place.kind === "bot" ? null : choice.place.botChatId,
        status: "waiting" as const,
      })),
      true,
    );
    return Promise.resolve(current);
  };
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: computer,
  });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31_000);
  });
  await screen.findByText("Couldn't change", { exact: true });
  const tryAgain = screen.getByRole("button", { name: /Try again/ });
  const saves = task.chatChoiceRequests().filter(({ kind }) => kind === "save");
  expect(saves.length).toBeGreaterThan(1);
  expect(saves[0]).toEqual(saves[1]);
  failSaves = false;
  fireEvent.click(tryAgain);
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(saves.length + 1),
  );
  expect(choosingLine()).toContain("Load test will be a worker");
});

it("drops Undo and its sentence when another device adds a choice", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await screen.findByRole("button", { name: "Undo" });
  const external = [
    {
      chatId: "load",
      place: { kind: "agent" as const, botChatId: "checkout" },
      parentChatId: "checkout",
      status: "waiting" as const,
    },
    {
      chatId: "refund",
      place: { kind: "agent" as const, botChatId: "checkout" },
      parentChatId: "checkout",
      status: "waiting" as const,
    },
  ];
  task.setChatChoicesAnswer(() =>
    Promise.resolve(choicesAnswer("m3", external, true)),
  );
  const callsBefore = task.chatChoicesCalls();
  act(() => {
    for (const listener of listeners) listener("reconnect");
  });
  await waitFor(() =>
    expect(task.chatChoicesCalls()).toBeGreaterThan(callsBefore),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(),
  );
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "Your change is applied at the end.",
  );
  expect(screen.getByRole("dialog").textContent).toContain("Load test");
  expect(screen.getByRole("dialog").textContent).toContain("Refund edge cases");
});

it("keeps a folded destination group folded on a later unchanged read", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await screen.findByRole("button", { name: "Undo" });
  const groupButton = screen.getByRole("button", { name: /2 workers/ });
  fireEvent.click(groupButton);
  await waitFor(() =>
    expect(groupButton.getAttribute("aria-expanded")).toBe("false"),
  );
  task.setChatChoicesAnswer(() =>
    Promise.resolve(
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
  const reads = task.chatChoicesCalls();
  act(() => {
    for (const listener of listeners) listener("reconnect");
  });
  await waitFor(() => expect(task.chatChoicesCalls()).toBeGreaterThan(reads));
  expect(groupButton.getAttribute("aria-expanded")).toBe("false");
});

it("keeps Load test's open list and follows another device's moved choice", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await openList("Load test");
  task.setChatChoicesAnswer(() =>
    Promise.resolve(
      choicesAnswer(
        "m2",
        [
          {
            chatId: "load",
            place: { kind: "agent", botChatId: "stripe" },
            parentChatId: "stripe",
            status: "waiting",
          },
        ],
        true,
      ),
    ),
  );
  const reads = task.chatChoicesCalls();
  act(() => {
    for (const listener of listeners) listener("reconnect");
  });
  await waitFor(() => expect(task.chatChoicesCalls()).toBeGreaterThan(reads));
  const reopenedList = screen.getByRole("listbox", { name: "Change to" });
  expect(reopenedList.isConnected).toBe(true);
  expect(
    within(reopenedList)
      .getByRole("option", { name: "Plan the Stripe move" })
      .getAttribute("data-checked"),
  ).toBe("true");
  expect(
    screen
      .getAllByRole("button")
      .filter((button) => button.textContent.includes("Load test"))
      .some(
        (button) =>
          button.closest<HTMLElement>("[data-lit]")?.dataset.lit === "true",
      ),
  ).toBe(false);
});
