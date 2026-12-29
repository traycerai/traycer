import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  choose,
  choosingChats,
  choosingLine,
  keepsChoices,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  HOST_ID,
  type OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

installTabSyncCoordinator({ readyPromise: Promise.resolve() });
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
  useRouter: () => ({
    state: {
      location: {
        pathname: `/epics/${useEpicCanvasStore.getState().tabsById["lesson-tab"]?.epicId}/lesson-tab`,
      },
    },
  }),
}));

let mockHostClient: OpenedTask["hostClient"] | null = null;
const { binding, listeners } = vi.hoisted(() => {
  const listeners = new Set<(kind: "reconnect") => void>();
  return {
    listeners,
    binding: {
      transportKey: "choosing-older-computer-binding",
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
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mockHostClient,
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
beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  navigateMock.mockReset();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

function methods(withChoices: boolean): void {
  act(() => {
    recordNegotiatedHostMethods(HOST_ID, [
      ...BASE_COMPUTER_METHODS,
      "epic.listChatsDuringMigration",
      "epic.previewChatRoleChange",
      "epic.changeChatRole",
      ...(withChoices ? ["epic.chatChoices"] : []),
    ]);
  });
}

it("hides cached choices when the computer no longer has that method", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  mockHostClient = task.hostClient;
  await choose("Load test", "Checkout page redesign", "A worker of");
  await screen.findByRole("button", { name: "Undo" });
  expect(screen.getByRole("dialog").textContent).toContain(
    "Your change is applied at the end.",
  );
  act(() => {
    task.setRoleChangeSupport(
      ["epic.previewChatRoleChange", "epic.changeChatRole"],
      () => ({
        kind: "supported",
        changes: [{ from: "agent", to: "bot" }],
        undo: true,
      }),
    );
  });
  const calls = task.chatChoicesCalls();
  methods(false);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull(),
  );
  await screen.findByText("You can change chats when this finishes");
  const after = screen
    .getAllByRole("group", { name: "After" })
    .find((group) => group.textContent.includes("Load test"));
  if (after === undefined)
    throw new Error("Load test is not drawn under After");
  expect(within(after).getByText("Load test", { exact: true })).toBeTruthy();
  expect(screen.queryByText("Will work for Checkout page redesign")).toBeNull();
  expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(screen.queryByText(/applied at the end/)).toBeNull();
  expect(task.chatChoicesCalls()).toBe(calls);
  await act(async () => {
    for (const listener of listeners) listener("reconnect");
    await task.rig.handle.flush();
  });
  expect(task.chatChoicesCalls()).toBe(calls);
  methods(true);
  await screen.findByRole("button", { name: "Undo" });
  expect(choosingLine()).toContain("Load test will be a worker");
});

it.each([
  ["never answers", () => new Promise<never>(() => undefined)],
  ["answers with an error", () => Promise.reject(new Error("offline"))],
] as const)(
  "shows the waiting window when chatChoices %s",
  async (_label, answer) => {
    const task = await openChoosingTask({
      chats: choosingChats(),
      chatChoicesAnswer: answer,
    });
    await screen.findByText("You can change chats in a moment");
    expect(screen.queryByRole("button", { name: /Change to…/ })).toBeNull();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    const chatChoiceCalls = task.chatChoicesCalls();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(task.chatChoicesCalls()).toBe(chatChoiceCalls);
    expect(task.closeCalls()).toHaveLength(0);
    task.leave();
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
      "lesson-tab",
    );
  },
);
