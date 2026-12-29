import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import {
  choose,
  choosingChats,
  keepsChoices,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-nobody-binding",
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

it("shows the choosing controls before a permission role is known, then sends one save", async () => {
  const chats = choosingChats();
  const task = await openChoosingTask({
    chats,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await screen.findAllByText("Plan the Stripe move", { exact: true });
  expect(task.rig.handle.store.getState()).toMatchObject({
    permissionRole: null,
    confirmedPermissionRole: null,
  });
  await screen.findByRole("button", {
    name: "Change to… Load test",
  });
  expect(screen.getByText("Press Change to… on a chat")).toBeTruthy();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "Your change is",
  );

  await choose("Load test", "Checkout page redesign", "A worker of");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy(),
  );
  const saves = task.chatChoiceRequests().filter(({ kind }) => kind === "save");
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({
    kind: "save",
    choices: [
      { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
    ],
  });
});

it("does not ask the choices method when the computer does not support it", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    supportsChoices: false,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await screen.findAllByText("Plan the Stripe move", { exact: true });
  await waitFor(() => expect(task.chatChoicesCalls()).toBe(0));
  expect(screen.queryByText(/Change to…/)).toBeNull();
  expect(task.chatChoicesCalls()).toBe(0);
});

it("keeps both sides and their counts unchanged when no choices are saved", async () => {
  const chats = choosingChats();
  const supported = await openChoosingTask({
    chats,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await screen.findAllByText("Plan the Stripe move", { exact: true });
  const rows = (side: "Before" | "After") =>
    screen
      .getAllByRole("group", { name: side })
      .map((group) => group.textContent.replace(/Change to…/g, ""));
  const supportedRows = { before: rows("Before"), after: rows("After") };
  const supportedBottom = screen.getByText(
    /This usually takes under a minute\./,
  ).textContent;
  expect(
    supported.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);

  cleanup();
  useChatChoicesStore.setState({ tasks: new Map() });
  const unsupported = await openChoosingTask({
    chats,
    supportsChoices: false,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await screen.findAllByText("Plan the Stripe move", { exact: true });
  expect(rows("Before")).toEqual(supportedRows.before);
  expect(rows("After")).toEqual(supportedRows.after);
  expect(
    screen.getByText(/This usually takes under a minute\./).textContent,
  ).toBe(supportedBottom);
  expect(
    unsupported.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);
});
