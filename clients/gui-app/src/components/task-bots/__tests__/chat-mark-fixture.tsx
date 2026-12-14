import { expect, vi } from "vitest";
import { render } from "@testing-library/react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { BotMascotSize } from "@/components/task-bots/bot-mascot-frame";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * One task holding a bot with a saved look, a thread of it and a worker under
 * it, for the suites that check which mark a surface draws for a chat. A
 * surface that names a chat reads the task through the real registry, so a
 * suite warms the task with {@link warmMarkTask} and provides it with
 * `MarkTask` (`mark-task.tsx`).
 */
export const MARK_HOST_ID = "host-a";
export const BOT_ID = "mark-bot";
export const THREAD_ID = "mark-thread";
export const WORKER_ID = "mark-worker";
export const OWN_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};

export function markChats(
  hostId: string | null,
): ReadonlyArray<ChatProjection> {
  return [
    chatProjection(BOT_ID, {
      title: "Release helper",
      chatKind: "bot",
      appearance: OWN_LOOK,
      hostId,
    }),
    chatProjection(THREAD_ID, {
      title: "Changelog thread",
      chatKind: "thread",
      threadOf: BOT_ID,
      hostId,
    }),
    chatProjection(WORKER_ID, {
      title: "Test fixer",
      chatKind: "agent",
      parentId: BOT_ID,
      hostId,
    }),
  ];
}

/** Registers task `epicId` holding `chats` and returns its session. */
export function warmTask(
  epicId: string,
  chats: ReadonlyArray<ChatProjection>,
): OpenEpicStoreHandle {
  warmEpic(epicId, chats);
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not warm`);
  return handle;
}

/** Counts live `handle.store.subscribe` listeners on an open task store. */
export function watchStoreListeners(handle: OpenEpicStoreHandle): {
  readonly listeners: () => number;
} {
  const originalSubscribe = handle.store.subscribe.bind(handle.store);
  let listeners = 0;
  vi.spyOn(handle.store, "subscribe").mockImplementation((listener) => {
    listeners += 1;
    const stop = originalSubscribe(listener);
    return () => {
      listeners -= 1;
      stop();
    };
  });
  return { listeners: () => listeners };
}

/** Registers task `epicId` holding the three chats and returns its session. */
export function warmMarkTask(
  epicId: string,
  hostId: string | null,
): OpenEpicStoreHandle {
  return warmTask(epicId, markChats(hostId));
}

export interface MarkCounts {
  readonly mascots: ReadonlyArray<string>;
  readonly thread: number;
  readonly worker: number;
}

/** The chat marks inside `root`; a bot's mascot is named by its chat id. */
export function markCounts(root: ParentNode): MarkCounts {
  return {
    mascots: [...root.querySelectorAll('[data-testid^="bot-mascot-"]')].map(
      (node) => node.getAttribute("data-testid") ?? "",
    ),
    thread: root.querySelectorAll('[data-testid="thread-mark"]').length,
    worker: root.querySelectorAll('[data-testid="worker-mark"]').length,
  };
}

export const NO_MARK: MarkCounts = { mascots: [], thread: 0, worker: 0 };
export const BOT_MARK: MarkCounts = {
  mascots: [`bot-mascot-${BOT_ID}`],
  thread: 0,
  worker: 0,
};
export const THREAD_MARK: MarkCounts = { mascots: [], thread: 1, worker: 0 };
export const WORKER_MARK: MarkCounts = { mascots: [], thread: 0, worker: 1 };

/** What a mascot draws for `chatId` under `appearance`, as markup. */
export function mascotMarkup(
  chatId: string,
  appearance: ChatAppearance | null,
  size: BotMascotSize,
): string {
  const drawn = render(
    <BotMascot chatId={chatId} appearance={appearance} size={size} />,
  );
  const markup =
    drawn.container.querySelector('svg[data-slot="bot-mascot"]')?.innerHTML ??
    "";
  drawn.unmount();
  return markup;
}

/**
 * The bot's mascot inside `root` draws the bot's saved look, and not the
 * figure its chat id alone would draw, at the surface's slot `size`.
 */
export function expectSavedLook(root: ParentNode, size: BotMascotSize): void {
  const drawn = root.querySelector(
    `[data-testid="bot-mascot-${BOT_ID}"] svg[data-slot="bot-mascot"]`,
  )?.innerHTML;
  expect(drawn).toBe(mascotMarkup(BOT_ID, OWN_LOOK, size));
  expect(drawn).not.toBe(mascotMarkup(BOT_ID, null, size));
}
