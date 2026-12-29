import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  choose,
  choosingChats,
  choosingLine,
  keepsChoices,
  openWorkerGroup,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-special-presses-binding",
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

it("saves a bot with workers as a worker immediately without another question", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Plan the Stripe move", "Load test", "A worker of");
  await screen.findByRole("button", { name: "Undo" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(1);
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save")[0],
  ).toMatchObject({
    choices: [
      { chatId: "stripe", place: { kind: "agent", botChatId: "load" } },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save")[1],
  ).toMatchObject({ choices: [] });
  expect(choosingLine()).not.toContain("will be a worker");
  const after = screen
    .getAllByRole("group", { name: "After" })
    .find((candidate) =>
      candidate.textContent.includes("Plan the Stripe move"),
    );
  if (after === undefined)
    throw new Error("Plan the Stripe move is not in After");
  expect(within(after).getByText("Plan the Stripe move")).toBeTruthy();
  openWorkerGroup("Plan the Stripe move");
  expect(within(after).getByRole("button", { name: "3 workers" })).toBeTruthy();
});
