import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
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
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import {
  choicesAnswer,
  choicesRefusalAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const stream = vi.hoisted(() => ({
  listeners: new Set<(kind: "reconnect") => void>(),
}));
const binding = vi.hoisted(() => ({
  transportKey: "choosing-refused-earlier-binding",
  client: {
    subscribeAvailabilityRecovered: (listener: (kind: "reconnect") => void) => {
      stream.listeners.add(listener);
      return () => stream.listeners.delete(listener);
    },
  },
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
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
  stream.listeners.clear();
});

function isLit(name: string): boolean {
  return screen
    .getAllByRole("group", { name: "After" })
    .flatMap((group) => [
      ...group.querySelectorAll<HTMLElement>("[data-lit='true']"),
    ])
    .some((row) => row.textContent.includes(name));
}

it("keeps the group folded on the unchanged read after an earlier refusal", async () => {
  let current: Extract<
    MigrationChatChoicesResponse,
    { kind: "choices" }
  >["choices"] = [];
  let mark = 1;
  let saves = 0;
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request: MigrationChatChoicesRequest) => {
      if (request.kind === "save") {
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
      }
      return Promise.resolve(choicesAnswer(`m${String(mark)}`, current, true));
    },
  });
  await choose("Load test", "Plan the Stripe move", "A worker of");
  await screen.findByRole("button", { name: "Undo" });
  const group = screen.getByRole("button", { name: /4 workers/ });
  fireEvent.click(group);
  await waitFor(() =>
    expect(group.getAttribute("aria-expanded")).toBe("false"),
  );
  await choose("Refund edge cases", "Checkout page redesign", "A worker of");
  await screen.findByText("Couldn't change: that bot cannot take it");
  await waitFor(() => expect(group.getAttribute("aria-expanded")).toBe("true"));
  expect(isLit("Load test")).toBe(false);
  expect(isLit("Refund edge cases")).toBe(false);
  expect(choosingLine()).not.toContain("Load test will be a worker");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "applied at the end",
  );
  fireEvent.click(group);
  await waitFor(() =>
    expect(group.getAttribute("aria-expanded")).toBe("false"),
  );
  const before = task.chatChoicesCalls();
  task.setChatChoicesAnswer(() =>
    Promise.resolve(choicesAnswer(`m${String(mark)}`, current, true)),
  );
  act(() => {
    for (const listener of stream.listeners) listener("reconnect");
  });
  await waitFor(() => expect(task.chatChoicesCalls()).toBeGreaterThan(before));
  expect(group.getAttribute("aria-expanded")).toBe("false");
});

it("keeps the other earlier choice applied when one is refused", async () => {
  let current: Extract<
    MigrationChatChoicesResponse,
    { kind: "choices" }
  >["choices"] = [];
  let mark = 1;
  let saves = 0;
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request: MigrationChatChoicesRequest) => {
      if (request.kind === "save") {
        saves += 1;
        if (saves === 3)
          return Promise.resolve(
            choicesRefusalAnswer(
              `m${String(mark)}`,
              current.filter(({ chatId }) => chatId !== "load"),
              true,
              [{ chatId: "load", reason: "bot-archived", connections: [] }],
            ),
          );
        current = request.choices.map(({ chatId, place }) => ({
          chatId,
          place,
          parentChatId: place.kind === "bot" ? null : place.botChatId,
          status: "waiting" as const,
        }));
        mark += 1;
      }
      return Promise.resolve(choicesAnswer(`m${String(mark)}`, current, true));
    },
  });
  await choose("Load test", "Plan the Stripe move", "A worker of");
  await screen.findByRole("button", { name: "Undo" });
  await choose("Webhook handler", "A bot of its own", undefined);
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  await choose("Refund edge cases", "Checkout page redesign", "A worker of");
  await screen.findByText("Couldn't change: that bot cannot take it");
  expect(choosingLine()).toContain("Webhook handler");
  expect(screen.getByRole("dialog").textContent).toContain(
    "Your change is applied at the end.",
  );
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "Your 2 changes are applied at the end.",
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(3);
});
