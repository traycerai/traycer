import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { OpenedTask } from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  choosingChats,
  keepsChoices,
  openList,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { choicesAnswer } from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";

const stream = vi.hoisted(() => ({
  listeners: new Set<(kind: "reconnect") => void>(),
}));
const binding = vi.hoisted(() => ({
  transportKey: "choosing-other-device-binding",
  client: {
    subscribeAvailabilityRecovered: (listener: (kind: "reconnect") => void) => {
      stream.listeners.add(listener);
      return () => stream.listeners.delete(listener);
    },
  },
  pin: () => undefined,
  unpin: () => undefined,
}));
const viewport = vi.hoisted(() => ({
  phone: false,
  listeners: new Set<() => void>(),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  const mobileApp = await import("@/lib/mobile-app");
  const react = await import("react");
  return {
    ...original,
    useIsMobileViewport: () =>
      react.useSyncExternalStore(
        (listener) => {
          viewport.listeners.add(listener);
          return () => viewport.listeners.delete(listener);
        },
        () => viewport.phone || mobileApp.isPhoneLayoutOnly(),
      ),
  };
});
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "default" }),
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
  useHostDirectoryEntry: () => mockLocalHostEntry,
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
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

function phone(): void {
  act(() => {
    viewport.phone = true;
    setPhoneLayoutOnly(false);
    for (const listener of viewport.listeners) listener();
  });
}
function reconnect(): void {
  for (const listener of stream.listeners) listener("reconnect");
}
async function updateExternal(
  task: OpenedTask,
  before: number,
  mark: string,
): Promise<void> {
  task.setChatChoicesAnswer(() =>
    Promise.resolve(
      choicesAnswer(
        mark,
        [
          {
            chatId: "load",
            place: { kind: "thread", botChatId: "stripe" },
            parentChatId: "stripe",
            status: "waiting",
          },
        ],
        true,
      ),
    ),
  );
  act(reconnect);
  await waitFor(() => expect(task.chatChoicesCalls()).toBeGreaterThan(before));
}
beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  viewport.phone = false;
  setPhoneLayoutOnly(false);
  stream.listeners.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("keeps the desktop list open on another device's thread choice", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await openList("Load test");
  const before = task.chatChoicesCalls();
  await updateExternal(task, before, "m3");
  const updatedList = await screen.findByRole("listbox", { name: "Change to" });
  await waitFor(() =>
    expect(
      within(updatedList)
        .getByRole("tab", { name: "A thread of" })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  );
  expect(
    within(updatedList)
      .getByRole("option", { name: "Plan the Stripe move" })
      .getAttribute("data-checked"),
  ).toBe("true");
  expect(document.activeElement?.closest("[role=listbox]")).toBe(updatedList);
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);
  fireEvent.mouseDown(
    within(updatedList).getByRole("tab", { name: "A worker of" }),
  );
  await waitFor(() =>
    expect(
      within(updatedList)
        .getByRole("tab", { name: "A worker of" })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  );
  const calls = task.chatChoicesCalls();
  await updateExternal(task, calls, "m4");
  await waitFor(() => expect(task.chatChoicesCalls()).toBeGreaterThan(calls));
  const stillOpen = screen.getByRole("listbox", { name: "Change to" });
  expect(
    within(stillOpen)
      .getByRole("tab", { name: "A worker of" })
      .getAttribute("aria-selected"),
  ).toBe("true");
});

it("keeps the open Load test list and follows a worker choice from another device", async () => {
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  await openList("Load test");
  task.setChatChoicesAnswer(() =>
    Promise.resolve(
      choicesAnswer(
        "m3",
        [
          {
            chatId: "load",
            place: { kind: "agent", botChatId: "stripe" },
            parentChatId: "stripe",
            status: "waiting",
          },
        ],
        true,
      ),
    ),
  );
  const reads = task.chatChoicesCalls();
  act(reconnect);
  await waitFor(() => expect(task.chatChoicesCalls()).toBeGreaterThan(reads));
  const list = screen.getByRole("listbox", { name: "Change to" });
  expect(list.isConnected).toBe(true);
  expect(
    within(list)
      .getByRole("option", { name: "Plan the Stripe move" })
      .getAttribute("data-checked"),
  ).toBe("true");
  expect(
    screen
      .getAllByRole("button")
      .filter((button) => button.textContent.includes("Load test"))
      .some(
        (button) =>
          button.closest<HTMLElement>("[data-lit]")?.dataset.lit === "true",
      ),
  ).toBe(false);
});

it("keeps the phone sheet on another device's thread choice", async () => {
  phone();
  const task = await openChoosingTask({
    chats: choosingChats(),
    chatChoicesAnswer: keepsChoices({ initial: [] }),
  });
  const after = await screen.findByRole("tab", { name: /^After/ });
  fireEvent.mouseDown(after);
  const row = (await screen.findAllByRole("button", { name: "Load test" })).at(
    -1,
  );
  if (row === undefined) throw new Error("Load test row was not drawn");
  fireEvent.click(row);
  await screen.findByRole("listbox", { name: "Change to" });
  const before = task.chatChoicesCalls();
  await updateExternal(task, before, "m3");
  const updatedList = await screen.findByRole("listbox", { name: "Change to" });
  await waitFor(() =>
    expect(
      within(updatedList)
        .getByRole("tab", { name: "A thread of" })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  );
  expect(updatedList.contains(document.activeElement)).toBe(true);
  expect(
    within(updatedList)
      .getByRole("option", { name: "Plan the Stripe move" })
      .getAttribute("data-checked"),
  ).toBe("true");
  expect(
    task.chatChoiceRequests().filter(({ kind }) => kind === "save"),
  ).toEqual([]);
  fireEvent.mouseDown(
    within(updatedList).getByRole("tab", { name: "A worker of" }),
  );
  await waitFor(() =>
    expect(
      within(updatedList)
        .getByRole("tab", { name: "A worker of" })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  );
  const calls = task.chatChoicesCalls();
  await updateExternal(task, calls, "m4");
  await waitFor(() => expect(task.chatChoicesCalls()).toBeGreaterThan(calls));
  const stillOpen = screen.getByRole("listbox", { name: "Change to" });
  expect(
    within(stillOpen)
      .getByRole("tab", { name: "A worker of" })
      .getAttribute("aria-selected"),
  ).toBe("true");
});
