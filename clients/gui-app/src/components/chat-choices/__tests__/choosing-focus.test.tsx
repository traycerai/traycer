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
  choose,
  choosingChats,
  keepsChoices,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-focus-binding",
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

function rowContainsFocus(name: string): boolean {
  return screen
    .getAllByText(name, { exact: true })
    .map((text) => text.closest<HTMLButtonElement>("button")?.parentElement)
    .some((container) => container?.contains(document.activeElement) === true);
}

function litRow(name: string): HTMLElement {
  const row = screen
    .getAllByText(name, { exact: true })
    .map((text) => text.closest<HTMLElement>("[data-lit]"))
    .find(
      (candidate) => candidate !== null && candidate.dataset.lit === "true",
    );
  if (row === undefined || row === null)
    throw new Error(`${name} row is not lit`);
  return row;
}

it("keeps focus at the row end while a choice waits and after it", async () => {
  let resolveSave = (_answer: MigrationChatChoicesResponse): void => undefined;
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
  await choose("Load test", "Checkout page redesign", "A worker of");
  await waitFor(() =>
    expect(
      rowContainsFocus("Load test"),
      document.activeElement?.outerHTML,
    ).toBe(true),
  );
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement?.matches(":disabled")).toBe(false);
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
  await screen.findByRole("button", { name: "Undo" });
  await waitFor(() =>
    expect(
      rowContainsFocus("Load test"),
      document.activeElement?.outerHTML,
    ).toBe(true),
  );
  expect(litRow("Load test").contains(document.activeElement)).toBe(true);
});

it("keeps focus at the row end while Undo waits and after it", async () => {
  let hold = false;
  let resolveSave = (_answer: MigrationChatChoicesResponse): void => undefined;
  const computer = keepsChoices({ initial: [] });
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request) => {
      if (request.kind === "save" && hold)
        return new Promise<MigrationChatChoicesResponse>((resolve) => {
          resolveSave = resolve;
        });
      return computer(request);
    },
  });
  await choose("Load test", "Checkout page redesign", undefined);
  await screen.findByRole("button", { name: "Undo" });
  hold = true;
  const undo = screen.getByRole("button", { name: "Undo" });
  // A click gives it the focus in a browser, and then it is disabled.
  undo.focus();
  fireEvent.click(undo);
  await screen.findByText("Changing");
  await waitFor(() =>
    expect(
      rowContainsFocus("Load test"),
      document.activeElement?.outerHTML,
    ).toBe(true),
  );
  act(() => resolveSave(choicesAnswer("m3", [], true)));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  await waitFor(() =>
    expect(
      rowContainsFocus("Load test"),
      document.activeElement?.outerHTML,
    ).toBe(true),
  );
});
