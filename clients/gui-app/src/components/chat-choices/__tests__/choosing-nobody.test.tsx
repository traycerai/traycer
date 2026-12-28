import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  ChatChoicePlace,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import {
  choosingChats,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";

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

function choicesFrom(
  choices: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
  }[],
  mark: string,
): ChatChoicesResponse {
  return choicesAnswer(
    mark,
    choices.map(({ chatId, place }) => ({
      chatId,
      place,
      parentChatId: place.kind === "bot" ? null : place.botChatId,
      status: "waiting" as const,
    })),
    true,
  );
}

function computer() {
  let mark = 1;
  let current: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
  }[] = [];
  return (
    request:
      | { readonly kind: "read"; readonly epicId: string }
      | {
          readonly kind: "save";
          readonly epicId: string;
          readonly mark: string;
          readonly choices: readonly {
            readonly chatId: string;
            readonly place: ChatChoicePlace;
          }[];
        },
  ) => {
    if (request.kind === "save" && request.mark === `m${String(mark)}`) {
      current = request.choices;
      mark += 1;
    }
    return Promise.resolve(choicesFrom(current, `m${String(mark)}`));
  };
}

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("shows the choosing controls before a permission role is known, then sends one save", async () => {
  const chats = choosingChats();
  const task = await openChoosingTask({ chats, chatChoicesAnswer: computer() });
  expect(task.rig.handle.store.getState()).toMatchObject({
    permissionRole: null,
    confirmedPermissionRole: null,
  });
  const change = await screen.findByRole("button", {
    name: "Change to… Load test",
  });
  expect(screen.getByText("Press Change to… on a chat")).toBeTruthy();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "Your change is",
  );

  fireEvent.click(change);
  const list = await screen.findByRole("listbox", { name: "Change to" });
  fireEvent.click(within(list).getByRole("tab", { name: "A worker of" }));
  fireEvent.click(
    within(list).getByRole("option", { name: "Checkout page redesign" }),
  );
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
    chatChoicesAnswer: computer(),
  });
  await waitFor(() => expect(task.chatChoicesCalls()).toBe(0));
  expect(screen.queryByText(/Change to…/)).toBeNull();
  expect(task.chatChoicesCalls()).toBe(0);
});

it("draws no change button when the computer answers none", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: () =>
      Promise.resolve({ kind: "none", reason: "not available" }),
  });
  await waitFor(() =>
    expect(task.chatChoiceRequests().length).toBeGreaterThan(0),
  );
  expect(screen.queryByText(/Change to…/)).toBeNull();
  expect(task.chatChoiceRequests().some(({ kind }) => kind === "save")).toBe(
    false,
  );
});
