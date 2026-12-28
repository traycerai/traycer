import { fireEvent, screen, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, vi } from "vitest";
import type { Row } from "@traycer/protocol/environment/connector-linear-app";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  mountInTask,
  sectionLoaded,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  linearApp,
  linearServer,
  type Linear,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { setupBotChannelsHooks } from "./bot-channels-support";

export const writeText = vi.fn<(text: string) => Promise<void>>();

setupBotChannelsHooks();

afterEach(() => {
  closeBotSettings();
  coolAllEpics();
  vi.restoreAllMocks();
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
});

export function mountReviewer(server: Server, options: HarnessOptions) {
  const task = warmTask(BOT.taskId, [
    chatProjection(BOT.botChatId, { title: "Reviewer", chatKind: "bot" }),
    chatProjection("worker-1", {
      title: "Issue triage",
      chatKind: "agent",
      parentId: BOT.botChatId,
    }),
    chatProjection("thread-1", {
      title: "Checkout",
      chatKind: "thread",
      threadOf: BOT.botChatId,
    }),
  ]);
  return mountInTask(server, { ...options, botName: "Reviewer" }, task);
}

export async function show(linear: Linear, options: HarnessOptions) {
  const server = linearServer(linear);
  const view = mountReviewer(server, options);
  await sectionLoaded();
  return { server, ...view };
}

export async function openPanel(user: UserEvent): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole("button", { name: "Linear settings" }),
  );
  const panel = await screen.findByRole("dialog", { name: "Linear" });
  await within(panel).findByRole("list", { name: "What it hears" });
  return panel;
}

export function openMenu(): void {
  fireEvent.keyDown(screen.getByRole("button", { name: "More for Linear" }), {
    key: "Enter",
  });
}

export function rowsOf(panel: HTMLElement): readonly string[] {
  return within(within(panel).getByRole("list", { name: "What it hears" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);
}

export function rowWith(
  state: Row["state"],
  name: string | null,
  actions: Row["actions"],
): Row {
  const base = linearApp("Reviewer").linearApp;
  return { ...base, state, name, actions };
}
