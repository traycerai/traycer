import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  choose,
  choosingChats,
  choosingLine,
  keepsChoices,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { parsed } from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-failed-wait-binding",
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

it("keeps and undoes choices after the migration fails", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", undefined);
  await screen.findByRole("button", { name: "Undo" });
  expect(choosingLine()).toContain("Load test will be a worker");
  await task.sendFrame(
    parsed({
      kind: "migrationFailed",
      authorityEpoch: "choosing-wait-next",
      epicId: task.epicId,
      reason: "BINDING",
    }),
  );
  await screen.findByRole("heading", { name: "Migration didn't finish" });
  expect(screen.getByRole("dialog").textContent).toContain(
    "Load test will be a worker",
  );
  expect(
    screen.getByText("Your data is safe. Your change is kept."),
  ).toBeTruthy();
  await choose("Refund edge cases", "Checkout page redesign", undefined);
  await screen.findByRole("button", { name: "Undo" });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(3),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save")[2],
  ).toMatchObject({
    choices: [
      { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
    ],
  });
});

it("does not show change reassurance after failure when no choice was made", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const before = choosingLine();
  await task.sendFrame(
    parsed({
      kind: "migrationFailed",
      authorityEpoch: "choosing-wait-next",
      epicId: task.epicId,
      reason: "BINDING",
    }),
  );
  await screen.findByRole("heading", { name: "Migration didn't finish" });
  expect(
    screen.queryByText("Your data is safe. Your change is kept."),
  ).toBeNull();
  expect(choosingLine()).not.toContain("Your change");
  expect(before).toBe("Press Change to… on a chat");
});

it("keeps the choice over Retry and lets Undo clear it", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", undefined);
  await screen.findByRole("button", { name: "Undo" });
  await task.sendFrame(
    parsed({
      kind: "migrationFailed",
      authorityEpoch: "choosing-wait-next",
      epicId: task.epicId,
      reason: "SOURCE",
    }),
  );
  await screen.findByRole("heading", { name: "Migration didn't finish" });
  expect(
    screen.getByText("Your data is safe. Your change is kept."),
  ).toBeTruthy();

  await task.drop();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await act(async () => {
    task.transport.open();
    await task.rig.handle.flush();
  });
  await screen.findByRole("heading", { name: "Migrating your task" });
  await task.saySnapshot({ state: "expected" }, "choosing-wait-retried", {
    state: "running",
    progress: { phase: "upload", chunksDone: 2, chunksTotal: 3 },
  });
  await screen.findByRole("button", { name: "Undo" });
  expect(choosingLine()).toContain("Load test will be a worker");
  expect(screen.getByRole("dialog").textContent).toContain(
    "Your change is applied at the end.",
  );

  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(
      task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
    ).toHaveLength(2),
  );
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save")[1],
  ).toMatchObject({ choices: [] });
  await waitFor(() => expect(choosingLine()).not.toContain("will be a worker"));
});
