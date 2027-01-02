/// <reference types="node" />

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * A task's chats that came ahead of its own list of them are drawn and nothing
 * else: nothing is sent, started, marked as read or changed for a chat before
 * the cloud has said that the reader may open the task. So whatever acts on a
 * chat reads the task (`handle.store`), which does not hold them, and each file
 * that reads them is here with what it draws.
 */
const READERS: Readonly<Record<string, string>> = {
  "stores/chats/opening-transcript.ts": "what the chat's stream brought",
  "stores/chats/chat-session-store.ts": "what the chat's stream brought",
  "stores/epics/open-epic/chats-ahead.ts": "holds them",
  "stores/epics/open-epic/store.ts": "holds them",
  "hooks/epic/use-chats-ahead.ts": "hands them to what draws",
  "hooks/epic/use-epic-activity-status.ts": "a task's working mark",
  "hooks/composer/use-mention-names-in-text.ts":
    "the names a drawn text calls chats by",
  "markdown/components/traycer-chat-reference.tsx":
    "the names a drawn text calls chats by",
  "stores/notifications/needs-you-items.ts":
    "the names in the list of what waits for the person",
  "stores/use-working-epic-ids.ts": "which tasks are said to work",
  "components/chat/use-reference-chip-labels.ts":
    "the names a drawn text calls chats by",
  "components/courier/use-courier-names.ts":
    "the names a drawn text calls chats by",
  "components/epic-canvas/chats-ahead-scope.tsx": "hands them to what draws",
  "components/epic-canvas/renderers/tile-chats-ahead.tsx":
    "the chat's own view, its thread header and its box",
  "components/epic-canvas/renderers/use-show-chats-ahead.ts":
    "hands them to what draws",
  "components/epic-canvas/renderers/chat-tile.tsx":
    "whether the chat is there to be opened, which its host decides",
  "components/epic-canvas/canvas/tab-strip.tsx": "a tab's name and mark",
  "components/epic-canvas/mobile/mobile-tile-label.tsx": "a tab's name",
  "components/epic-canvas/mobile/mobile-open-tabs-menu.tsx": "the tabs' names",
  "components/epic-canvas/mobile/switcher-last-tile-row.tsx": "a tab's name",
  "components/layout/tabs/side-strip/side-tab-hover-card.tsx":
    "the names and marks on a tab's card",
  "components/layout/tabs/side-strip/strip-agent-group.tsx":
    "the mark of a row and the tab a press on it opens",
  "components/layout/tabs/side-strip/strip-task-agents.ts":
    "the names in a task's rows",
  "components/layout/tabs/side-strip/task-hover-card.tsx":
    "the bots on a task's card",
  "components/layout/tabs/side-strip/task-needs-you-counts.ts":
    "how many of a task's chats wait for the person",
  "components/layout/tabs/side-strip/task-summary-bots.tsx":
    "what a task's row says of its bots",
  "components/task-bots/bot-tab-states-scope.tsx": "the tabs' states",
  "components/task-bots/use-task-chat-mark.ts": "a chat's mark",
  "components/task-bots/task-panel/task-attention-scope.tsx":
    "which chats the attention filter shows",
  "components/task-bots/task-panel/task-panel-bots-search.tsx":
    "that the search waits for the task's own",
  "components/task-bots/task-panel/task-panel-bots-tab.tsx": "the list of bots",
  "components/task-bots/task-panel/task-rail-bodies.tsx": "the count of bots",
  "components/task-bots/task-panel/task-rail-context.ts": "the count of bots",
  "components/task-bots/task-panel/task-rail-scope.tsx": "the list of bots",
  "lib/bots-in-tasks/chat-title-kind-for-task.ts":
    "the row a task's lists show a chat on, and its untitled name there",
  "lib/bots-in-tasks/open-task-pane.ts": "the tab a press on a row opens",
  "lib/canvas/tile-open/open-tile.ts":
    "that a chat its computer still converts opens no tab",
  "lib/canvas/tile-open/tile-to-save.ts":
    "that a tab opened for one of them is saved without its name",
  "lib/chats/published-chat-session.ts": "that a published copy has none",
  "lib/epic-selectors.ts":
    "a chat's name, time and kind where another task's is drawn, and whether it is archived or still converted",
  "lib/registries/epic-session-registry.ts": "the marks of a task's row",
  "stores/replica-memory/chat-owned-state-account.ts": "the memory they take",
};

/**
 * Within a chat's own view, and wherever the task's chats are listed,
 * `useEpicStore` and `useMaybeEpicStore` read those chats too. Each file that
 * reads the task's chats through them and also acts is here with what holds
 * that back until the task's own list has them.
 */
const ACTS: Readonly<Record<string, string>> = {
  "components/courier/use-courier-chat.ts":
    "a chat counts as seen from its snapshot on",
  "components/epic-canvas/canvas/use-rename-canvas-tab.ts":
    "the selector reads artifact mode and the chat write routes against the task's own rows",
  "components/epic-canvas/mobile/switcher-row-actions.tsx":
    "drawn where the task alone is read",
  "components/epic-canvas/renderers/bot-move-dialog.tsx":
    "each move checks the task's own row again after waking the destination",
  "components/epic-canvas/renderers/chat-draft-tile.tsx":
    "drawn where the task alone is read",
  "components/epic-canvas/renderers/chat-tile.tsx":
    "HeldPresses holds Undo and Edit until the chat's own snapshot opens it and drops the press on refusal",
  "components/epic-canvas/sidebar/epic-sidebar.tsx":
    "drawn where the task alone is read",
  "components/epic-canvas/sidebar/new-conversation-modal.tsx":
    "drawn where the task alone is read",
  "components/migration-lesson/use-migration-lesson-window.ts":
    "drawn where the task alone is read",
  "components/task-bots/bot-channels/jira-listening.tsx":
    "drawn in the bot settings, where the task alone is read",
  "components/task-bots/bot-people/bot-service-audience.tsx":
    "drawn in the bot settings, where the task alone is read",
  "components/task-bots/bot-settings-dialog.tsx":
    "drawn where the task alone is read",
  "components/task-bots/bot-triggers/webhook/bot-webhooks.tsx":
    "drawn in the bot settings, where the task alone is read",
  "components/task-bots/task-panel/thread-row-manage.tsx":
    "a row changes nothing while its chats are drawn ahead of the task's list",
};

const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const READS =
  /\b(?:chatsAhead|taskAsDrawn|drawsChatsAhead|chatsAheadOf|useChatsAhead|ChatsAheadScope|useRowsOfOpenTask|useChatListed|openingTaskChats|BotsAheadContext|useRegisteredEpicDrawnAgents)\b/;
const READS_THROUGH_THE_TASK = [
  /\buse(?:Maybe)?EpicStore\(/,
  /\bchats\b|\b(?:chatRow|taskChatRole|threadParentId|selectChat\w*)\(/,
  /\b(?:use\w*Mutation(?:ForClient)?|begin\w*Mutation|sendAction|useChatMove)\(|\buseMutation\b|\.(?:mutate|mutateAsync|request)\(|\bmarkThreadSeen\b/,
];

function filesWith(...all: readonly RegExp[]): readonly string[] {
  return readdirSync(SRC_DIR, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => {
      if (
        !/\.tsx?$/.test(file) ||
        /(?:^|\/)(?:__tests__|test-support)\//.test(file)
      )
        return false;
      const text = readFileSync(path.join(SRC_DIR, file), "utf8");
      return all.every((pattern) => pattern.test(text));
    })
    .sort();
}

it("only what is listed here reads the chats that came ahead of the task's list", () => {
  expect(filesWith(READS)).toEqual(Object.keys(READERS).sort());
});

it("only what is listed here reads the task's chats where those are drawn, and acts", () => {
  expect(filesWith(...READS_THROUGH_THE_TASK)).toEqual(
    Object.keys(ACTS).sort(),
  );
});
