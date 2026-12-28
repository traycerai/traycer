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
import {
  choosingChats,
  choosingLine,
  keepsChoices,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  choicesAnswer,
  choicesRefusalAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const viewport = vi.hoisted(() => ({
  phone: false,
  listeners: new Set<() => void>(),
}));
const binding = vi.hoisted(() => ({
  transportKey: "choosing-phone-binding",
  client: { subscribeAvailabilityRecovered: () => () => undefined },
  pin: () => undefined,
  unpin: () => undefined,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  const mobileApp = await import("@/lib/mobile-app");
  const react = await import("react");
  return {
    ...original,
    useIsMobileViewport: () =>
      react.useSyncExternalStore(
        (listener) => {
          viewport.listeners.add(listener);
          return () => viewport.listeners.delete(listener);
        },
        () => viewport.phone || mobileApp.isPhoneLayoutOnly(),
      ),
  };
});
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "default" }),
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

function phone(): void {
  act(() => {
    viewport.phone = true;
    setPhoneLayoutOnly(false);
    for (const listener of viewport.listeners) listener();
  });
}

async function tapChat(name: string): Promise<HTMLElement> {
  const after = await screen.findByRole("tab", { name: /^After/ });
  fireEvent.mouseDown(after);
  await waitFor(() => expect(after.getAttribute("aria-selected")).toBe("true"));
  const rows = screen.getAllByRole("button", {
    name: new RegExp(`^${name}(?:\\s|$)`),
  });
  const row = rows.at(-1);
  if (row === undefined) throw new Error(`After ${name} row was not found`);
  fireEvent.click(row);
  return row;
}

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  viewport.phone = false;
  setPhoneLayoutOnly(false);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("shows the phone instruction and no change buttons before a row is tapped", async () => {
  phone();
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  expect(choosingLine()).toContain(
    "Tap a chat to make it a bot, thread or worker",
  );
  expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull();
});

it("does not open another row while a choice is waiting for its answer", async () => {
  phone();
  let resolveSave = (_answer: MigrationChatChoicesResponse): void => {
    throw new Error("save answer was not held");
  };
  const computer = (request: MigrationChatChoicesRequest) =>
    request.kind === "save"
      ? new Promise<MigrationChatChoicesResponse>((resolve) => {
          resolveSave = resolve;
        })
      : Promise.resolve(choicesAnswer("m1", [], true));
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: computer,
  });
  await tapChat("Load test");
  fireEvent.click(
    screen.getByRole("option", { name: "Checkout page redesign" }),
  );
  await waitFor(() => expect(screen.getByText("Changing")).toBeTruthy());
  await tapChat("Refund edge cases");
  expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull();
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
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy(),
  );
});

it("lights a chat that cannot be chosen without opening its sheet", async () => {
  phone();
  const chats = choosingChats().map((chat) =>
    chat.chatId === "load" ? { ...chat, canChoose: false } : chat,
  );
  await openChoosingTask({
    chats,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const tappedRow = await tapChat("Load test");
  expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull();
  const row = tappedRow.closest<HTMLElement>("[data-lit]");
  expect(row?.getAttribute("data-lit")).toBe("true");
});

it("shows the computer's refusal under the row that was refused", async () => {
  phone();
  const answer = (request: MigrationChatChoicesRequest) =>
    Promise.resolve(
      request.kind === "save"
        ? choicesRefusalAnswer("m1", [], true, [
            { chatId: "load", reason: "bot-archived", connections: [] },
          ])
        : choicesAnswer("m1", [], true),
    );
  await openChoosingTask({ chats: choosingChats(), chatChoicesAnswer: answer });
  await tapChat("Load test");
  fireEvent.click(
    screen.getByRole("option", { name: "Checkout page redesign" }),
  );
  await waitFor(() =>
    expect(
      screen.getByText("Couldn't change: that bot cannot take it"),
    ).toBeTruthy(),
  );
});

it("closes the sheet after a choice and undoes it with an empty list", async () => {
  phone();
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await tapChat("Load test");
  fireEvent.click(
    screen.getByRole("option", { name: "Checkout page redesign" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull(),
  );
  expect(
    screen.getByRole("tab", { name: /^After/ }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(choosingLine()).toContain("Load test will be a worker");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save")[1],
  ).toMatchObject({ choices: [] });
});

it("keeps After selected and lights the moved row so its new place can be changed", async () => {
  phone();
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await tapChat("Load test");
  fireEvent.click(
    screen.getByRole("option", { name: "Checkout page redesign" }),
  );
  await waitFor(() =>
    expect(choosingLine()).toContain("Load test will be a worker"),
  );
  expect(
    screen.getByRole("tab", { name: /^After/ }).getAttribute("aria-selected"),
  ).toBe("true");
  const row = await tapChat("Load test");
  expect(row.closest<HTMLElement>("[data-lit]")?.getAttribute("data-lit")).toBe(
    "true",
  );
  expect(
    screen
      .getByRole("option", { name: "Checkout page redesign" })
      .getAttribute("data-checked"),
  ).toBe("true");
});
