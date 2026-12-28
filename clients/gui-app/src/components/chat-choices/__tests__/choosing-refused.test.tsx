import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MigrationChatChoicesRequest,
  MigrationChatChoicesResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  choosingChats,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import {
  choicesAnswer,
  choicesRefusalAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-refused-binding",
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
  useHostDirectoryEntry: () => mockLocalHostEntry,
}));
vi.mock("@/lib/host/stream-auth-revalidator", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-auth-revalidator")
  >()),
  useStreamAuthRevalidator: () => null,
}));
function emptyAnswer(
  mark: string,
  open: boolean,
): MigrationChatChoicesResponse {
  return choicesAnswer(mark, [], open);
}

async function pressWorkerChoice(chatId: string, botName: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: `Change to… ${chatId}` }),
  );
  const list = await screen.findByRole("listbox", { name: "Change to" });
  fireEvent.click(within(list).getByRole("tab", { name: "A worker of" }));
  fireEvent.click(await screen.findByRole("option", { name: botName }));
}

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("keeps a refused chat in place and shows the computer's reason", async () => {
  const chats = choosingChats();
  const mark = "m1";
  const answer = (
    request: MigrationChatChoicesRequest,
  ): Promise<MigrationChatChoicesResponse> => {
    if (request.kind === "save") {
      return Promise.resolve(
        choicesRefusalAnswer(mark, [], true, [
          { chatId: "load", reason: "bot-archived", connections: [] },
        ]),
      );
    }
    return Promise.resolve(emptyAnswer(mark, true));
  };
  const task = await openChoosingTask({ chats, chatChoicesAnswer: answer });
  await pressWorkerChoice("Load test", "Checkout page redesign");
  await waitFor(() =>
    expect(
      screen.getByText("Couldn't change: that bot cannot take it"),
    ).toBeTruthy(),
  );
  expect(screen.queryByText("Try again: Load test")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Change to… Load test" }),
  ).toBeTruthy();
  const saves = task.chatChoiceRequests().filter(({ kind }) => kind === "save");
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({
    choices: [
      { chatId: "load", place: { kind: "agent", botChatId: "checkout" } },
    ],
  });
});

it("uses the short refusal copy for an unknown reason", async () => {
  const answer = (
    request: MigrationChatChoicesRequest,
  ): Promise<MigrationChatChoicesResponse> =>
    Promise.resolve(
      request.kind === "save"
        ? choicesRefusalAnswer("m1", [], true, [
            { chatId: "load", reason: "new-reason", connections: [] },
          ])
        : emptyAnswer("m1", true),
    );
  await openChoosingTask({ chats: choosingChats(), chatChoicesAnswer: answer });
  await pressWorkerChoice("Load test", "Checkout page redesign");
  await waitFor(() =>
    expect(screen.getByText("Couldn't change", { exact: true })).toBeTruthy(),
  );
});
