import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  HOST_ID,
  type MigrationChatChoicesResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  choose,
  choosingChats,
  choosingLine,
  openChoosingTask,
  keepsChoices,
} from "@/components/chat-choices/test-support/choosing-rig";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const { binding, listeners } = vi.hoisted(() => {
  const listeners = new Set<(kind: "reconnect") => void>();
  return {
    listeners,
    binding: {
      transportKey: "choosing-access-lost",
      client: {
        subscribeAvailabilityRecovered: (
          listener: (kind: "reconnect") => void,
        ) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      pin: () => undefined,
      unpin: () => undefined,
    },
  };
});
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
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("drops a choice when access is lost and makes no later save", async () => {
  useWhatsNewStore.getState().close();
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: () =>
      Promise.resolve(
        choicesAnswer(
          "m1",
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
  });
  act(() => {
    task.setRoleChangeSupport(
      ["epic.previewChatRoleChange", "epic.changeChatRole"],
      () => ({
        kind: "supported",
        changes: [{ from: "agent", to: "bot" }],
        undo: true,
      }),
    );
    recordNegotiatedHostMethods(HOST_ID, [
      ...BASE_COMPUTER_METHODS,
      "epic.listChatsDuringMigration",
      "epic.chatChoices",
      "epic.previewChatRoleChange",
      "epic.changeChatRole",
    ]);
  });
  await screen.findByRole("button", { name: "Change to… Refund edge cases" });
  const savesBefore = task
    .chatChoiceRequests()
    .filter(({ kind }) => kind === "save");
  task.setChatChoicesAnswer(() =>
    Promise.resolve({ kind: "none", reason: "no-access" }),
  );
  const callsBefore = task.chatChoicesCalls();
  act(() => {
    for (const listener of listeners) listener("reconnect");
  });
  await waitFor(() =>
    expect(task.chatChoicesCalls()).toBeGreaterThan(callsBefore),
  );
  await screen.findByText("You can change chats when this finishes");
  expect(screen.queryByText("Will work for Checkout page redesign")).toBeNull();
  expect(screen.queryByText(/Change to…/)).toBeNull();
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toHaveLength(savesBefore.length);
  expect(task.roleChangeSupportCalls()).toBeGreaterThan(0);
});

it("drops everything when access is lost while Undo waits", async () => {
  useWhatsNewStore.getState().close();
  let readHeld = false;
  const computer = keepsChoices({ initial: [] });
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: (request) => {
      if (request.kind === "read" && readHeld) {
        return new Promise<MigrationChatChoicesResponse>(() => undefined);
      }
      return computer(request);
    },
  });
  act(() => {
    task.setRoleChangeSupport(
      ["epic.previewChatRoleChange", "epic.changeChatRole"],
      () => ({
        kind: "supported",
        changes: [{ from: "agent", to: "bot" }],
        undo: true,
      }),
    );
    recordNegotiatedHostMethods(HOST_ID, [
      ...BASE_COMPUTER_METHODS,
      "epic.listChatsDuringMigration",
      "epic.chatChoices",
      "epic.previewChatRoleChange",
      "epic.changeChatRole",
    ]);
  });
  await choose("Load test", "Checkout page redesign", undefined);
  await screen.findByRole("button", { name: "Undo" });

  readHeld = true;
  const beforeHeldRead = task.chatChoicesCalls();
  act(() => {
    for (const listener of listeners) listener("reconnect");
  });
  await waitFor(() =>
    expect(task.chatChoicesCalls()).toBeGreaterThan(beforeHeldRead),
  );
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Changing");

  task.setChatChoicesAnswer(() =>
    Promise.resolve({ kind: "none", reason: "no-access" }),
  );
  const accessCallsBefore = task.chatChoicesCalls();
  act(() => {
    for (const listener of listeners) listener("reconnect");
  });
  await waitFor(() =>
    expect(task.chatChoicesCalls()).toBeGreaterThan(accessCallsBefore),
  );
  await screen.findByText("You can change chats when this finishes");
  expect(screen.queryByText("Load test will be a worker")).toBeNull();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(screen.queryByText(/Change to…/)).toBeNull();
  expect(screen.queryByText(/applied at the end/)).toBeNull();
  expect(task.roleChangeSupportCalls()).toBeGreaterThan(0);

  readHeld = false;
  task.setChatChoicesAnswer(() =>
    Promise.resolve(choicesAnswer("m2", [], true)),
  );
  const afterAccessReturns = task.chatChoicesCalls();
  act(() => {
    for (const listener of listeners) listener("reconnect");
  });
  await waitFor(() =>
    expect(task.chatChoicesCalls()).toBeGreaterThan(afterAccessReturns),
  );
  await screen.findByRole("button", { name: "Change to… Load test" });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(choosingLine()).not.toContain("will be a worker");
});
