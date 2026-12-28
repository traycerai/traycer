import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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
