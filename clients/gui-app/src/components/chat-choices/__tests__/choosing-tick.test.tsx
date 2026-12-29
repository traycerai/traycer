import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type {
  MigrationChatChoicesRequest,
  MigrationChatChoicesResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  choose,
  choosingChats,
  keepsChoices,
  openList,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import {
  choicesAnswer,
  choicesRefusalAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-tick-binding",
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
beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("speaks only the ticked place in either half", async () => {
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({
      initial: [
        { chatId: "load", place: { kind: "thread", botChatId: "checkout" } },
      ],
    }),
  });
  fireEvent.click(screen.getByRole("button", { name: /1 worker/ }));
  const list = await openList("Load test");
  expect(
    within(list)
      .getByRole("tab", { name: "A thread of" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(
    within(list)
      .getByRole("option", { name: "Checkout page redesign" })
      .getAttribute("aria-description"),
  ).toBe("What it will be");
  fireEvent.mouseDown(within(list).getByRole("tab", { name: "A worker of" }));
  await waitFor(() =>
    expect(
      within(list)
        .getByRole("tab", { name: "A worker of" })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  );
  expect(
    within(list)
      .getAllByRole("option")
      .every((option) => option.getAttribute("aria-description") === null),
  ).toBe(true);
});

it("closes the earlier refused place's tick without a save", async () => {
  let current: Extract<
    MigrationChatChoicesResponse,
    { kind: "choices" }
  >["choices"] = [];
  let mark = 1;
  let saves = 0;
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request) => {
      if (request.kind === "read")
        return Promise.resolve(choicesAnswer("m1", current, true));
      saves += 1;
      if (saves === 2)
        return Promise.resolve(
          choicesRefusalAnswer(`m${String(mark)}`, current, true, [
            { chatId: "load", reason: "bot-archived", connections: [] },
          ]),
        );
      current = request.choices.map(({ chatId, place }) => ({
        chatId,
        place,
        parentChatId: place.kind === "bot" ? null : place.botChatId,
        status: "waiting" as const,
      }));
      mark += 1;
      return Promise.resolve(choicesAnswer(`m${String(mark)}`, current, true));
    },
  });
  await choose("Load test", "Plan the Stripe move", "A worker of");
  await screen.findByRole("button", { name: "Undo" });
  await choose("Refund edge cases", "Checkout page redesign", "A worker of");
  await screen.findByText("Couldn't change: that bot cannot take it");
  const list = await openList("Load test");
  expect(
    within(list)
      .getByRole("tab", { name: "A worker of" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  const stripe = within(list).getByRole("option", {
    name: "Plan the Stripe move",
  });
  expect(stripe.getAttribute("data-checked")).toBe("true");
  expect(stripe.getAttribute("aria-description")).toBe("What it will be");
  fireEvent.click(stripe);
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull(),
  );
  expect(
    screen.getByText("Couldn't change: that bot cannot take it"),
  ).toBeTruthy();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(2);
  await choose("Webhook handler", "A bot of its own", undefined);
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(3),
  );
  const savesSent = task
    .chatChoiceRequests()
    .filter(
      (
        request,
      ): request is Extract<MigrationChatChoicesRequest, { kind: "save" }> =>
        request.kind === "save",
    );
  expect(savesSent).toHaveLength(3);
  expect(
    savesSent.map(({ mark: requestMark, choices }) => ({
      mark: requestMark,
      choices,
    })),
  ).toEqual([
    {
      mark: "m1",
      choices: [
        { chatId: "load", place: { kind: "agent", botChatId: "stripe" } },
      ],
    },
    {
      mark: "m2",
      choices: [
        { chatId: "load", place: { kind: "agent", botChatId: "stripe" } },
        { chatId: "refund", place: { kind: "agent", botChatId: "checkout" } },
      ],
    },
    {
      mark: "m2",
      choices: [{ chatId: "webhook", place: { kind: "bot" } }],
    },
  ]);
});

it("closes on the tick without saving and keeps a refusal reason", async () => {
  let mark = 1;
  let refusals = 0;
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request) => {
      if (request.kind === "save") {
        refusals += 1;
        if (refusals === 1)
          return Promise.resolve(
            choicesRefusalAnswer("m1", [], true, [
              { chatId: "refund", reason: "bot-archived", connections: [] },
            ]),
          );
        mark += 1;
        return Promise.resolve(
          choicesAnswer(
            `m${String(mark)}`,
            request.choices.map(({ chatId, place }) => ({
              chatId,
              place,
              parentChatId: place.kind === "bot" ? null : place.botChatId,
              status: "waiting" as const,
            })),
            true,
          ),
        );
      }
      return Promise.resolve(choicesAnswer(`m${String(mark)}`, [], true));
    },
  });
  await choose("Refund edge cases", "Checkout page redesign", "A worker of");
  await screen.findByText("Couldn't change: that bot cannot take it");
  const list = await openList("Refund edge cases");
  const own = within(list).getByRole("option", { name: "A bot of its own" });
  expect(own.getAttribute("data-checked")).toBe("true");
  fireEvent.click(own);
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull(),
  );
  expect(
    screen.getByText("Couldn't change: that bot cannot take it"),
  ).toBeTruthy();
  await choose("Load test", "Checkout page redesign", "A worker of");
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  expect(
    task
      .chatChoiceRequests()
      .filter(
        (
          request,
        ): request is Extract<MigrationChatChoicesRequest, { kind: "save" }> =>
          request.kind === "save",
      )
      .map(({ choices }) => choices),
  ).toEqual([
    [{ chatId: "refund", place: { kind: "agent", botChatId: "checkout" } }],
    [{ chatId: "load", place: { kind: "agent", botChatId: "checkout" } }],
  ]);
});

it("retries a refused place with exactly one save", async () => {
  let saves = 0;
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request) => {
      if (request.kind === "read")
        return Promise.resolve(choicesAnswer("m1", [], true));
      saves += 1;
      return Promise.resolve(
        saves === 1
          ? choicesRefusalAnswer(
              "m2",
              [
                {
                  chatId: "load",
                  place: { kind: "bot" },
                  parentChatId: null,
                  status: "waiting",
                },
              ],
              true,
              [
                {
                  chatId: "load",
                  reason: "changed-since-asked",
                  connections: [],
                },
              ],
            )
          : choicesAnswer(
              "m3",
              request.choices.map(({ chatId, place }) => ({
                chatId,
                place,
                parentChatId: place.kind === "bot" ? null : place.botChatId,
                status: "waiting" as const,
              })),
              true,
            ),
      );
    },
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  const retry = await screen.findByRole("button", { name: /Try again/ });
  fireEvent.click(retry);
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save")[1],
  ).toMatchObject({
    choices: [
      { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
    ],
  });
});

it("speaks the bot place as the tick", async () => {
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({
      initial: [{ chatId: "load", place: { kind: "bot" } }],
    }),
  });
  const list = await openList("Load test");
  expect(
    within(list)
      .getByRole("option", { name: "A bot of its own" })
      .getAttribute("aria-description"),
  ).toBe("What it will be");
  expect(
    within(list)
      .getAllByRole("option")
      .filter((option) => option.getAttribute("aria-description") !== null),
  ).toHaveLength(1);
});

it("does not save when a ticked bot place is pressed again", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({
      initial: [{ chatId: "load", place: { kind: "bot" } }],
    }),
  });
  const list = await openList("Load test");
  const ticked = within(list).getByRole("option", { name: "A bot of its own" });
  expect(ticked.getAttribute("data-checked")).toBe("true");
  fireEvent.click(ticked);
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull(),
  );
  await choose("Refund edge cases", "Checkout page redesign", "A worker of");
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(1),
  );
  expect(
    task.chatChoiceRequests().filter((request) => request.kind === "save"),
  ).toEqual([
    {
      kind: "save",
      epicId: task.epicId,
      mark: "m1",
      choices: [
        { chatId: "load", place: { kind: "bot" } },
        { chatId: "refund", place: { kind: "agent", botChatId: "checkout" } },
      ],
    },
  ]);
});
