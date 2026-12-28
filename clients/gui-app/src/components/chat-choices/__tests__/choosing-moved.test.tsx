import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import {
  choose,
  choosingChats,
  keepsChoices,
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
  transportKey: "choosing-moved-binding",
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

function movedRow(name: string): HTMLElement {
  const row = screen
    .getAllByText(name, { exact: true })
    .map((text) => text.closest<HTMLElement>("[data-lit]"))
    .find((candidate) => candidate !== null);
  if (row === undefined) throw new Error(`${name} row is not drawn`);
  return row;
}

it("opens the destination group and lights Load test after it moves", async () => {
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await waitFor(() =>
    expect(movedRow("Load test").getAttribute("data-lit")).toBe("true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Change to… Load test" }));
  const option = await screen.findByRole("option", {
    name: "Checkout page redesign",
  });
  expect(option.getAttribute("data-checked")).toBe("true");
});

it("lights Load test at its old bot place after Undo", async () => {
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(movedRow("Load test").getAttribute("data-lit")).toBe("true"),
  );
  expect(movedRow("Load test").textContent).toContain("Load test");
});

it("moves focus into the moved row after choice and Undo", async () => {
  await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await waitFor(() => {
    const row = movedRow("Load test");
    expect(row.contains(document.activeElement)).toBe(true);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => {
    const row = movedRow("Load test");
    expect(row.contains(document.activeElement)).toBe(true);
  });
});

it("draws a refused chat without lighting it", async () => {
  const answer = (request: { readonly kind: string }) =>
    Promise.resolve(
      request.kind === "save"
        ? choicesRefusalAnswer("m1", [], true, [
            { chatId: "load", reason: "bot-archived", connections: [] },
          ])
        : choicesAnswer("m1", [], true),
    );
  await openChoosingTask({ chats: choosingChats(), chatChoicesAnswer: answer });
  await choose("Load test", "Checkout page redesign", "A worker of");
  await screen.findByText("Couldn't change: that bot cannot take it");
  expect(
    screen.getAllByText("Load test", { exact: true }).length,
  ).toBeGreaterThan(0);
  expect(
    screen
      .getAllByText("Load test", { exact: true })
      .every(
        (text) =>
          text.closest<HTMLElement>("[data-lit]")?.dataset.lit !== "true",
      ),
  ).toBe(true);
});

it("draws the last moved worker while Show 50 more remains", async () => {
  const chats: ChatDuringMigration[] = [
    {
      chatId: "bot",
      title: "Big bot",
      parentChatId: null,
      role: { kind: "bot" },
      createdAt: 0,
      archived: false,
      canChoose: true,
    },
    {
      chatId: "load",
      title: "Load test",
      parentChatId: null,
      role: { kind: "bot" },
      createdAt: 1,
      archived: false,
      canChoose: true,
    },
    ...Array.from({ length: 80 }, (_, index) => ({
      chatId: `worker-${String(index)}`,
      title: `Worker ${String(index)}`,
      parentChatId: "bot",
      role: { kind: "agent" as const },
      createdAt: index + 1,
      archived: false,
      canChoose: true,
    })),
  ];
  await openChoosingTask({
    chats,
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await choose("Load test", "Big bot", "A worker of");
  await waitFor(() =>
    expect(movedRow("Load test").getAttribute("data-lit")).toBe("true"),
  );
  expect(
    screen.getAllByRole("button", { name: /Show 50 more/ }).length,
  ).toBeGreaterThan(0);
  expect(movedRow("Load test").textContent).toContain("Load test");
});
