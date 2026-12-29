import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { OpenedTask } from "@/components/migration-lesson/test-support/lesson-task-rig";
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
  transportKey: "choosing-way-back-binding",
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

function openWorkersOf(position: number): void {
  fireEvent.click(
    screen.getAllByRole("button", { name: /3 workers/ })[position],
  );
}

function lastSave(task: OpenedTask) {
  return task
    .chatChoiceRequests()
    .filter(({ kind }) => kind === "save")
    .at(-1);
}

it("goes back to the suggested place without a choice, a sentence or Undo", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  openWorkersOf(0);
  await choose("Webhook handler", "A bot of its own", undefined);
  await screen.findByRole("button", { name: "Undo" });
  await choose("Webhook handler", "Plan the Stripe move", "A worker of");
  await waitFor(() =>
    expect(choosingLine()).toBe("Press Change to… on a chat"),
  );
  expect(lastSave(task)).toMatchObject({ mark: "m2", choices: [] });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("says that a chat stays what it was while another choice is left, with Undo", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({
      initial: [
        { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
      ],
    }),
  });
  openWorkersOf(0);
  await choose("Webhook handler", "A bot of its own", undefined);
  await screen.findByRole("button", { name: "Undo" });
  await choose("Webhook handler", "Plan the Stripe move", "A worker of");
  await waitFor(() =>
    expect(choosingLine()).toContain("Webhook handler stays a worker"),
  );
  expect(lastSave(task)).toMatchObject({
    choices: [
      { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
    ],
  });
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
});
