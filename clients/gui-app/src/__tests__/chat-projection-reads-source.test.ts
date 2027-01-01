/// <reference types="node" />

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { GIT_OUTPUT_MAX_BUFFER_BYTES } from "../../../../scripts/git-output-limit.cjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const APP = "clients/gui-app/src/";

// An ID from a tab, message, notification, activity or link may be a worker
// the list omits. Add a named hold before a surface reads one of those IDs.
// Record the count as well as the reason, so a second read in an audited
// file still needs review.
const READS: Readonly<Partial<Record<string, readonly [number, string]>>> = {
  "components/agent-conversation/agent-conversation-tile.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/chat-role-change/make-role-dialog.tsx": [
    3,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "components/chat-role-change/role-change-heading.tsx": [
    2,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "components/chat-role-change/role-change-notices.tsx": [
    1,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "components/chat-role-change/use-offered-places.ts": [
    1,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "components/chat-role-change/use-worker-role-changes.ts": [
    1,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "components/chat-role-change/worker-role-buttons.tsx": [
    1,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "components/chat/bot-service-lines.tsx": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/chat/composer/chat-composer.tsx": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/chat/composer/picker/task-bot-mention-entries.ts": [
    4,
    "The picker derives candidates from the list and the active feed holds.",
  ],
  "components/chat/quote/worker-quote.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/chat/segments/webhook/use-thread-bot.ts": [
    1,
    "The scoped chat or its retained bot and thread supplies the lookup.",
  ],
  "components/chat/segments/webhook/webhook-card-live.tsx": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/chat/service-rows/teams-service-row.tsx": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/chat/service-rows/use-service-row-bot.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/chat/use-listed-chat-rows.ts": [
    2,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/chat/use-open-chat-requests.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/chat/use-reference-chip-labels.ts": [
    1,
    "Legacy UI and search use rows present in the drawn task, with a saved label or cache fallback for names.",
  ],
  "components/composer/use-sandbox-staging.tsx": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/courier/chat-history-fact.ts": [
    3,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/courier/courier-bot-exchange-line.tsx": [
    1,
    "The scoped chat or its retained bot and thread supplies the lookup.",
  ],
  "components/courier/courier-conversation-scope.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/courier/courier-peer-name.ts": [
    1,
    "The shared named reader holds the chat for the label, recipient, or phase.",
  ],
  "components/courier/courier-reply-bar.tsx": [
    1,
    "The shared named reader holds the chat for the label, recipient, or phase.",
  ],
  "components/courier/courier-thread-provider.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/courier/thread-starter.ts": [
    3,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/courier/use-courier-chat.ts": [
    5,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/courier/use-courier-exchange-peers.ts": [
    5,
    "The scoped chat or its retained bot and thread supplies the lookup.",
  ],
  "components/courier/use-courier-quote-color.ts": [
    2,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/courier/use-thread-opening.ts": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/epic-canvas/canvas/tab-group-view.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/epic-canvas/canvas/tab-strip.tsx": [
    2,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/epic-canvas/canvas/use-conversation-tab-title.ts": [
    1,
    "The shared named reader holds the chat for the label, recipient, or phase.",
  ],
  "components/epic-canvas/canvas/use-rename-canvas-tab.ts": [
    1,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "components/epic-canvas/canvas/use-saved-tile-label.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/epic-canvas/comm-graph/use-comm-graph-jump.ts": [
    1,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "components/epic-canvas/hooks/use-epic-route-synchronization.ts": [
    5,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "components/epic-canvas/mobile/mobile-open-tabs-menu.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/epic-canvas/mobile/use-switcher-rename.ts": [
    1,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "components/epic-canvas/renderers/chat-draft-frame.tsx": [
    1,
    "The scoped chat or its retained bot and thread supplies the lookup.",
  ],
  "components/epic-canvas/renderers/chat-draft-tile.tsx": [
    3,
    "Folder selection waits for the whole list at the point where the most recently created chat matters.",
  ],
  "components/epic-canvas/renderers/chat-tile-runtime-gate.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/epic-canvas/renderers/chat-tile.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/epic-canvas/renderers/use-message-bot.ts": [
    2,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/epic-canvas/renderers/use-reveal-chat-in-tab.ts": [
    1,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "components/epic-canvas/sidebar/agent-host-section.tsx": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/epic-canvas/sidebar/epic-sidebar.tsx": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/epic-canvas/sidebar/new-conversation-modal.tsx": [
    1,
    "Folder selection waits for the whole list at the point where the most recently created chat matters.",
  ],
  "components/epic-canvas/sidebar/open-projected-sidebar-node.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/factory-dashboard/changes/request-bars.tsx": [
    1,
    "The shared named reader holds the chat for the label, recipient, or phase.",
  ],
  "components/layout/tabs/side-strip/task-hover-card.tsx": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/layout/voice/use-composer-call.ts": [
    1,
    "The shared named reader holds the chat for the label, recipient, or phase.",
  ],
  "components/migration-lesson/lesson-chats.ts": [
    1,
    "Opening the migration lesson requires a whole inventory.",
  ],
  "components/notifications/notification-chat.ts": [
    1,
    "The feed or open transcript owns the named hold. Synchronous delivery uses its row or sender fallback.",
  ],
  "components/sandboxes/sandbox-worker.tsx": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/settings/environment/use-slack-row-bots.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/answering-chat.ts": [
    2,
    "The scoped chat or its retained bot and thread supplies the lookup.",
  ],
  "components/task-bots/archive-bot-dialog.tsx": [
    1,
    "Opening delete or archive requires a confirmed whole inventory before this read authorizes work.",
  ],
  "components/task-bots/bot-avatar-menu.tsx": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/bot-channels/jira-listening.tsx": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/bot-mascot.tsx": [
    2,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/bot-people/bot-service-audience.tsx": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/bot-settings-dialog.tsx": [
    5,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/chat-rows.ts": [
    8,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/delete-bot-dialog.tsx": [
    1,
    "Opening delete or archive requires a confirmed whole inventory before this read authorizes work.",
  ],
  "components/task-bots/message-bot-about-chat.ts": [
    3,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/new-bot-conversation.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/new-bot-start.tsx": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/recipients.ts": [
    2,
    "The shared named reader holds the chat for the label, recipient, or phase.",
  ],
  "components/task-bots/task-chat-mark.ts": [
    1,
    "The scoped chat or its retained bot and thread supplies the lookup.",
  ],
  "components/task-bots/task-panel/cloud-chat-roles.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/task-panel/task-attention-scope.tsx": [
    2,
    "The feed or open transcript owns the named hold. Synchronous delivery uses its row or sender fallback.",
  ],
  "components/task-bots/task-panel/task-panel-bots-search.tsx": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/task-panel/task-panel-bots-tab.tsx": [
    5,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/task-panel/task-panel-open.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/task-panel/task-panel-reveal.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/task-panel/thread-row-manage.tsx": [
    2,
    "Opening delete or archive requires a confirmed whole inventory before this read authorizes work.",
  ],
  "components/task-bots/task-panel/use-first-task-bot.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/task-panel/use-task-panel-chat-drag.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "components/task-bots/task-panel/use-thread-display-title.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-bots/use-bot-tab-live-chat.ts": [
    3,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "components/task-bots/use-task-chat-mark.ts": [
    3,
    "The scoped chat or its retained bot and thread supplies the lookup.",
  ],
  "components/task-bots/use-usage-bot-status.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "components/task-move/task-move-setup-strip.tsx": [
    2,
    "The move supplies its own bot and thread references, host, and saved label.",
  ],
  "hooks/bot-connectors/bot-picture-upload.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "hooks/bot-connectors/use-rules-returning-to-bot.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "hooks/chats/use-clone-source-listing.ts": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "hooks/chats/use-held-chat-deletions.ts": [
    1,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "hooks/chats/use-hold-task-chats.ts": [
    1,
    "The shared named reader owns the hold.",
  ],
  "hooks/chats/use-owned-by-viewer.ts": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "hooks/composer/use-mention-names-in-text.ts": [
    1,
    "The displayed text holds its scoped chat IDs through the task's named reader.",
  ],
  "hooks/epic/use-bot-delete-refusal.ts": [
    1,
    "Opening delete or archive requires a confirmed whole inventory before this read authorizes work.",
  ],
  "hooks/epic/use-epic-chat-mutations.ts": [
    1,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "hooks/epic/use-epic-node-host-ids.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "hooks/worktree/use-latest-conversation-workspace-seed.ts": [
    1,
    "Folder selection waits for the whole list at the point where the most recently created chat matters.",
  ],
  "lib/bots-in-tasks/bot-and-thread-reader.ts": [
    2,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "lib/bots-in-tasks/bot-tabs.ts": [
    3,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "lib/bots-in-tasks/chat-title-kind-for-task.ts": [
    4,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "lib/bots-in-tasks/last-used-bot-host.ts": [
    1,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "lib/bots-in-tasks/task-chat-census.ts": [
    2,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "lib/bots-in-tasks/unlabelled-cloud-chat.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "lib/chat-role-change/change-chat-role.ts": [
    1,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "lib/chat-role-change/role-change-notice.ts": [
    1,
    "An open role window owns whole-list demand, including its completion or refusal notice.",
  ],
  "lib/chat-search/legacy-search-writer.ts": [
    1,
    "Legacy UI and search use rows present in the drawn task, with a saved label or cache fallback for names.",
  ],
  "lib/chats/chat-tab-ownership.ts": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "lib/chats/pending-chat-creations.ts": [
    1,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "lib/chats/transcript-index-to-open.ts": [
    1,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "lib/commands/actions/new-chat.ts": [
    1,
    "A click reads the selected row. Its mounted tab, retained graph endpoints, or named open owns the hold.",
  ],
  "lib/commands/sources/bots.source.ts": [
    2,
    "The bot or thread is present in the short list. The owner key still selects its copy.",
  ],
  "lib/commands/sources/open/chats-subpage.ts": [
    1,
    "The surface is built from rows it already has, with the same task and ownership checks.",
  ],
  "lib/epic-selectors.ts": [
    29,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "lib/epics/agent-subtree-delete.ts": [
    1,
    "Opening delete or archive requires a confirmed whole inventory before this read authorizes work.",
  ],
  "lib/epics/thread-delete.ts": [
    2,
    "Opening delete or archive requires a confirmed whole inventory before this read authorizes work.",
  ],
  "lib/notifications/payload.ts": [
    1,
    "The feed or open transcript owns the named hold. Synchronous delivery uses its row or sender fallback.",
  ],
  "lib/registries/epic-session-registry.ts": [
    2,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "lib/task-bots/bot-delete-guard.ts": [
    5,
    "Opening delete or archive requires a confirmed whole inventory before this read authorizes work.",
  ],
  "lib/worktree/teardown-agent-names.ts": [
    1,
    "The holder dialog retains each named chat owner while it shows them.",
  ],
  "providers/support-context-registry-bridge.tsx": [
    1,
    "The displayed tab holds its chat and ancestors through the task tab reader.",
  ],
  "stores/epics/open-epic/chat-retraction.ts": [
    1,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "stores/epics/open-epic/projection-helpers.ts": [
    3,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "stores/epics/open-epic/runtime/chat-record-table.ts": [
    1,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "stores/epics/open-epic/store.ts": [
    3,
    "The replica reconciles facts for this ID. The UI caller owns any named hold.",
  ],
  "stores/use-own-turn-epic-ids.ts": [
    1,
    "The feed or open transcript owns the named hold. Synchronous delivery uses its row or sender fallback.",
  ],
};

function indexedReads(name: string): readonly number[] {
  const source = ts.createSourceFile(
    name,
    readFileSync(path.join(ROOT, name), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    const indexedProjection =
      ts.isElementAccessExpression(node) &&
      /\bchats\??\.byId$/.test(node.expression.getText(source));
    const chatRowCall =
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "chatRow" &&
      node.arguments.length > 0 &&
      /\bchats\??\.byId\b/.test(node.arguments[0].getText(source));
    if (indexedProjection || chatRowCall) {
      lines.push(
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

it("accounts for each direct read of a projected chat by ID", () => {
  const candidates = execFileSync(
    "git",
    ["grep", "--untracked", "-l", "-E", "chats[?]?\\.byId|chatRow", "--", APP],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
    .split("\n")
    .filter(
      (file) =>
        /\.tsx?$/.test(file) && !/\/(?:__tests__|test-support)\//.test(file),
    );
  const found = new Set<string>();
  const changed: string[] = [];
  for (const file of candidates) {
    const lines = indexedReads(file);
    if (lines.length === 0) continue;
    const name = file.slice(APP.length);
    found.add(name);
    const expected = READS[name]?.[0] ?? 0;
    if (expected !== lines.length) {
      changed.push(
        `${name} (${lines.join(", ")}), expected ${expected} direct reads`,
      );
    }
  }
  for (const name of Object.keys(READS)) {
    if (!found.has(name))
      changed.push(`${name} no longer reads the projection directly`);
  }
  expect(changed).toEqual([]);
});

const SHARED_READERS = new Set([
  "useChatById",
  "ensureChatsHeld",
  "useHoldChat",
  "useHoldChats",
  "useHoldChatsWithAncestors",
  "useHoldChatForSession",
  "useHoldRegisteredChats",
  "useNamedChat",
]);

/** These boundaries receive named IDs independently of the current inventory. */
const NAMED_BOUNDARIES: ReadonlyArray<{
  readonly file: string;
  readonly name: string;
  readonly through: string | null;
}> = [
  {
    file: "components/epic-canvas/sidebar/use-coalesced-browser-tab-drivers.ts",
    name: "useCoalescedBrowserTabDrivers",
    through: null,
  },
  {
    file: "components/factory-dashboard/use-open-dashboard-chat.ts",
    name: "useHoldsDashboardChat",
    through: null,
  },
  {
    file: "hooks/composer/use-mention-names-in-text.ts",
    name: "subscribeToNames",
    through: null,
  },
  {
    file: "components/task-bots/bot-triggers/webhook/bot-webhooks.tsx",
    name: "useWebhookReceiver",
    through: null,
  },
  {
    file: "components/task-bots/bot-channels/listening/listening-row.tsx",
    name: "ReceiverLine",
    through: null,
  },
  {
    file: "components/task-bots/bot-channels/gitlab/gitlab-panel.tsx",
    name: "Receiver",
    through: null,
  },
  {
    file: "components/task-bots/use-task-chat-mark.ts",
    name: "useTabChatMark",
    through: "useAnsweredTaskChatMark",
  },
  {
    file: "hooks/agent/use-a2a-message-peer.ts",
    name: "useA2AMessagePeer",
    through: null,
  },
  {
    file: "lib/epic-selectors.ts",
    name: "useRegisteredEpicLiveAgents",
    through: "useRegisteredAgentsIn",
  },
  {
    file: "lib/epic-selectors.ts",
    name: "useRegisteredEpicDrawnAgents",
    through: "useRegisteredAgentsIn",
  },
  {
    file: "lib/worktree/teardown-agent-names.ts",
    name: "useTeardownAgentNames",
    through: null,
  },
  { file: "lib/epic-selectors.ts", name: "useChatById", through: null },
  {
    file: "hooks/epic/use-epic-agent-open-ref.ts",
    name: "useEpicAgentOpenRef",
    through: null,
  },
  {
    file: "components/usage-analytics/usage-chat-breakdown.tsx",
    name: "useUsageChatTitle",
    through: null,
  },
  {
    file: "components/sandboxes/sandbox-worker.tsx",
    name: "SandboxWorkerLink",
    through: null,
  },
  {
    file: "components/factory-dashboard/changes/request-bars.tsx",
    name: "useAgentWorking",
    through: null,
  },
  {
    file: "components/chat/drawn-reply-quote.ts",
    name: "useQuotedAnswerPeople",
    through: null,
  },
];

function functionCalls(
  source: ts.SourceFile,
): ReadonlyMap<string, ReadonlySet<string>> {
  const functions = new Map<string, Set<string>>();
  function inspect(node: ts.Node, owner: string | null): void {
    let active = owner;
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      active = node.name.text;
      functions.set(active, new Set());
    }
    if (
      active !== null &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression)
    ) {
      functions.get(active)?.add(node.expression.text);
    }
    ts.forEachChild(node, (child) => inspect(child, active));
  }
  inspect(source, null);
  return functions;
}

it("requires a hold at each named read boundary, including readers reached through selectors", () => {
  const unheld: string[] = [];
  for (const { file, name, through } of NAMED_BOUNDARIES) {
    const filename = path.join(ROOT, APP, file);
    const source = ts.createSourceFile(
      filename,
      readFileSync(filename, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const calls = functionCalls(source);
    const direct = calls.get(name) ?? new Set<string>();
    let readers = direct;
    if (through !== null) {
      readers =
        (direct.has(through) ? calls.get(through) : undefined) ??
        new Set<string>();
    }
    if (![...readers].some((call) => SHARED_READERS.has(call))) {
      unheld.push(`${file} ${name} needs a shared named hold`);
    }
  }
  expect(unheld).toEqual([]);
});

// Trace calls to projection selectors that do not themselves hold their IDs.
// A new caller must hold its IDs, delegate to a holder, or account for where
// its ID already has evidence for the lifetime of that surface.
const SELECTORS_WITHOUT_HOLDS = [
  "mentionNamesFromOpenTasks",
  "useEpicAgentReference",
  "useEpicChatPendingMove",
  "useEpicNodeArchived",
  "useEpicNodeHostId",
  "useEpicNodeOwnerUserId",
  "useEpicTabDisplayTitle",
  "useMaybeEpicTreeNodeTitle",
  "useOwnerCheckedLiveChatTitle",
  "useRegisteredEpicAgentUpdatedAts",
];

const INDIRECT_EVIDENCE: Readonly<Partial<Record<string, string>>> = {
  "components/chat/drawn-reply-quote.ts drawnReplyQuote":
    "The find projection reads the quote strip's text. The displayed Courier strip calls useMentionNamesInText for its quoted block.",
  "components/chat/segments/answer-mention-doc.ts nameOf":
    "The mounted answer content uses subscribeToMentionNames for the answer text.",
  "components/courier/use-courier-names.ts threadWordsAt":
    "The find projection reads mounted Courier chips' preview words. CourierThreadChip calls useMentionNamesInText on its preview.",
  "components/epic-canvas/canvas/tab-strip.tsx useTabRenameControl":
    "The canvas's useHoldTaskChats retains its tab IDs through rename.",
  "components/epic-canvas/mobile/mobile-tile-label.tsx TileLabelBody":
    "The canvas's useHoldTaskChats retains the displayed tile ID.",
  "components/epic-canvas/mobile/switcher-last-tile-row.tsx SwitcherLastTileRowBody":
    "The last tile comes from the task's saved canvas and useHoldTaskChats retains it.",
  "components/epic-canvas/mobile/switcher-row-actions.tsx SwitcherRowActionsBody":
    "A chat action is created from a task canvas tab or a displayed task row. The tab is held by useHoldTaskChats and a worker list row is in the requested whole inventory.",
  "components/epic-canvas/mobile/use-tile-title-rename.ts useTileTitleRename":
    "The title is the active canvas tile. useHoldTaskChats retains that tile's ID.",
  "components/epic-canvas/renderers/chat-tile.tsx ChatTileForChat":
    "The task canvas holds the tile's ID through useHoldTaskChats, including during a move.",
  "components/epic-canvas/renderers/chat-tile.tsx useChatTileSessionViewModel":
    "The task canvas holds the tile's ID through useHoldTaskChats, including while its title resolves.",
  "components/epic-canvas/sidebar/chat-row-actions.tsx useChatRowManage":
    "Manages the displayed row. Worker rows are already held by inventory demand or by the caller's named tab or action.",
  "components/layout/tabs/side-strip/strip-task-agents.ts useStripTaskAgents":
    "The same refs are passed to useRegisteredEpicDrawnAgents, which holds them for the strip.",
  "hooks/composer/use-mention-names-in-text.ts useMentionNamesInText":
    "The hook's external subscription supplies all its scoped chat IDs to subscribeToNames.",
  "lib/epic-selectors.ts useEpicTabDisplayTitle":
    "Its tab callers pass a saved canvas tile and are checked separately.",
};

it("accounts for indirect projection lookups that do not own a named hold", () => {
  const candidates = execFileSync(
    "git",
    [
      "grep",
      "--untracked",
      "-l",
      "-E",
      SELECTORS_WITHOUT_HOLDS.join("|"),
      "--",
      APP,
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
    .split("\n")
    .filter(
      (file) =>
        /\.tsx?$/.test(file) && !/\/(?:__tests__|test-support)\//.test(file),
    );
  const selectors = new Set(SELECTORS_WITHOUT_HOLDS);
  const accounted = new Set<string>();
  const unheld: string[] = [];
  for (const file of candidates) {
    const calls = functionCalls(
      ts.createSourceFile(
        file,
        readFileSync(path.join(ROOT, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
      ),
    );
    for (const [name, called] of calls) {
      if (![...called].some((call) => selectors.has(call))) continue;
      if ([...called].some((call) => SHARED_READERS.has(call))) continue;
      const location = `${file.slice(APP.length)} ${name}`;
      if (!Object.hasOwn(INDIRECT_EVIDENCE, location)) unheld.push(location);
      else accounted.add(location);
    }
  }
  expect(unheld).toEqual([]);
  expect([...accounted].sort()).toEqual(Object.keys(INDIRECT_EVIDENCE).sort());
});

// A derived lookup can hide behind a map, a memo, a local name, or a helper's
// parameter. Trace the relevant values within each module before auditing its
// lookup sites. An imported list accessor is a root, including an import alias.
const INVENTORY_READERS = new Set([
  "useEpicChatRecords",
  "useVisibleChats",
  "useEpicChatProjections",
  "selectChatsById",
  "useTaskMoveInventory",
]);
const INVENTORY_OPERATIONS = new Set([
  "find",
  "findIndex",
  "some",
  "get",
  "has",
  "hasOwnProperty",
]);
const INVENTORY_TRANSFORMS = new Set([
  "filter",
  "map",
  "flatMap",
  "slice",
  "sort",
  "toSorted",
  "values",
  "entries",
  "keys",
  "fromEntries",
  "freeze",
]);

function inventorySymbol(node: ts.Node, checker: ts.TypeChecker) {
  return checker.getSymbolAtLocation(node);
}

function inventoryCallName(call: ts.CallExpression, checker: ts.TypeChecker) {
  if (!ts.isIdentifier(call.expression)) return null;
  const symbol = inventorySymbol(call.expression, checker);
  const imported = symbol?.declarations?.find(ts.isImportSpecifier);
  return imported?.propertyName?.text ?? call.expression.text;
}

function localInventoryFunction(
  expression: ts.Expression,
  checker: ts.TypeChecker,
): ts.FunctionLikeDeclaration | undefined {
  const declaration = inventorySymbol(expression, checker)?.valueDeclaration;
  if (declaration && ts.isFunctionDeclaration(declaration)) return declaration;
  if (!declaration || !ts.isVariableDeclaration(declaration)) return undefined;
  const value = declaration.initializer;
  if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)))
    return value;
}

function fileInventoryLookups(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
): readonly number[] {
  const inventory = new Set<ts.Symbol>();
  const returningInventory = new Set<ts.FunctionLikeDeclaration>();
  const remember = <T>(set: Set<T>, value: T | undefined): void => {
    if (value !== undefined) set.add(value);
  };
  const isInventoryCall = (call: ts.CallExpression): boolean => {
    const name = inventoryCallName(call, checker);
    if (name !== null && INVENTORY_READERS.has(name)) return true;
    const local = localInventoryFunction(call.expression, checker);
    if (local !== undefined && returningInventory.has(local)) return true;
    if (
      name === "useMemo" ||
      name === "useStore" ||
      name === "useMaybeEpicStore" ||
      name === "usePeekedEpicState"
    )
      return call.arguments.some(isInventory);
    return (
      ts.isPropertyAccessExpression(call.expression) &&
      INVENTORY_TRANSFORMS.has(call.expression.name.text) &&
      (isInventory(call.expression.expression) ||
        call.arguments.some(isInventory))
    );
  };
  const isInventoryAlias = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) {
      const symbol = inventorySymbol(node, checker);
      const local = localInventoryFunction(node, checker);
      return (
        INVENTORY_READERS.has(node.text) ||
        (symbol !== undefined && inventory.has(symbol)) ||
        (local !== undefined && returningInventory.has(local))
      );
    }
    if (ts.isPropertyAccessExpression(node)) {
      return (
        (node.name.text === "byId" &&
          /\bchats$/.test(node.expression.getText(source))) ||
        isInventory(node.expression)
      );
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      return symbol !== undefined && inventory.has(symbol);
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
      return returningInventory.has(node);
    return false;
  };
  const isInventory = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node)) return isInventoryCall(node);
    if (ts.isNewExpression(node) && node.expression.getText(source) === "Map")
      return node.arguments?.some(isInventory) === true;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
      return isInventory(node.expression);
    if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node))
      return (
        ts.forEachChild(node, (child) => isInventory(child) || undefined) ===
        true
      );
    if (ts.isPropertyAssignment(node)) return isInventory(node.initializer);
    if (ts.isConditionalExpression(node))
      return isInventory(node.whenTrue) || isInventory(node.whenFalse);
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    )
      return isInventory(node.left) || isInventory(node.right);
    return isInventoryAlias(node);
  };

  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name))
      remember(inventory, inventorySymbol(name, checker));
    else
      for (const element of name.elements) {
        if (ts.isBindingElement(element)) bind(element.name);
      }
  };
  const sendArguments = (call: ts.CallExpression): void => {
    const fn = localInventoryFunction(call.expression, checker);
    if (fn === undefined) return;
    for (const [index, param] of fn.parameters.entries()) {
      const arg = call.arguments.at(index);
      if (arg !== undefined && isInventory(arg)) bind(param.name);
    }
  };
  const trace = (
    node: ts.Node,
    owner: ts.FunctionLikeDeclaration | undefined,
  ): void => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node)
    ) {
      owner = node;
      if (node.body !== undefined && isInventory(node.body))
        remember(returningInventory, node);
    }
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      isInventory(node.initializer)
    )
      bind(node.name);
    if (
      ts.isReturnStatement(node) &&
      node.expression &&
      isInventory(node.expression)
    )
      remember(returningInventory, owner);
    if (ts.isCallExpression(node)) sendArguments(node);
    ts.forEachChild(node, (child) => trace(child, owner));
  };
  function tracePass(): boolean {
    const before = inventory.size + returningInventory.size;
    trace(source, undefined);
    return inventory.size + returningInventory.size !== before;
  }
  while (tracePass()) {
    // Stop when every local alias and parameter has been reached.
  }

  // Direct indexed access and chatRow calls are checked by the first audit.
  // A matching membership guard for the same projection has the same evidence.
  const hasIndexedAccess = new Set<string>();
  const accessKey = (object: ts.Expression, key: ts.Expression): string =>
    object.getText(source) + "[" + key.getText(source) + "]";
  const findDirect = (node: ts.Node): void => {
    if (
      ts.isElementAccessExpression(node) &&
      /\bchats\??\.byId$/.test(node.expression.getText(source))
    )
      hasIndexedAccess.add(accessKey(node.expression, node.argumentExpression));
    ts.forEachChild(node, findDirect);
  };
  findDirect(source);
  const probe = (object: ts.Expression, key: ts.Expression): boolean =>
    isInventory(object) && !hasIndexedAccess.has(accessKey(object, key));
  const isLookupCall = (call: ts.CallExpression): boolean => {
    const { expression, arguments: args } = call;
    const name = expression.getText(source);
    if (name === "Object.fromEntries") return args.some(isInventory);
    const first = args.at(0);
    const second = args.at(1);
    if (name === "Object.hasOwn" || name.endsWith(".hasOwnProperty.call"))
      return (
        first !== undefined && second !== undefined && probe(first, second)
      );
    if (name === "chatRow")
      return (
        first !== undefined &&
        isInventory(first) &&
        !/\bchats\??\.byId\b/.test(first.getText(source))
      );
    return (
      ts.isPropertyAccessExpression(expression) &&
      INVENTORY_OPERATIONS.has(expression.name.text) &&
      isInventory(expression.expression)
    );
  };
  const isLookup = (node: ts.Node): boolean => {
    if (ts.isElementAccessExpression(node))
      return (
        isInventory(node.expression) &&
        !/\bchats\??\.byId$/.test(node.expression.getText(source))
      );
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InKeyword
    )
      return probe(node.right, node.left);
    if (ts.isNewExpression(node))
      return (
        node.expression.getText(source) === "Map" &&
        node.arguments?.some(isInventory) === true
      );
    return ts.isCallExpression(node) && isLookupCall(node);
  };
  const lines: number[] = [];
  const scan = (node: ts.Node): void => {
    if (isLookup(node))
      lines.push(
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      );
    ts.forEachChild(node, scan);
  };
  scan(source);
  return lines;
}

// Counts include direct reads already checked above. Each entry here also
// accounts for lookups through aliases and for membership probes.
const DERIVED_READS: Readonly<
  Partial<Record<string, readonly [number, string]>>
> = {
  "components/chat/composer/composer-drag-attachment.ts": [
    2,
    "The drag payload comes from a displayed chat row or an open canvas tab. Those views hold the row during the drag.",
  ],
  "components/chat/outside-bot.ts": [
    1,
    "The input is the open conversation's own row and its bot ID, held with the tab's ancestry.",
  ],
  "components/chat/use-listed-chat-rows.ts": [
    8,
    "Builds addresses from drawn list rows and owner-qualified references. Full-ID click readers hold named targets, and local prefixes require a whole answer.",
  ],
  "components/courier/chat-history-fact.ts": [
    1,
    "Checks the displayed Courier transcript and its current route. The stream or mounted tab owns the conversation.",
  ],
  "components/courier/courier-reply-bar.tsx": [
    1,
    "The composer uses the scoped conversation's retained bot and thread.",
  ],
  "components/courier/courier-thread-header.tsx": [
    3,
    "The header uses the currently mounted Courier conversation and its bot.",
  ],
  "components/courier/courier-thread-start.tsx": [
    4,
    "The new conversation reads the starting bot or thread anchored in the current tab.",
  ],
  "components/courier/thread-path.ts": [
    2,
    "The path is built from a mounted thread tile; the task's tab reader retains it.",
  ],
  "components/courier/thread-tile-chat.ts": [
    3,
    "The passed thread is the mounted tile, whose row and bot are retained.",
  ],
  "components/courier/use-courier-chat-scope.ts": [
    11,
    "Resolves the mounted conversation and the bot that owns it.",
  ],
  "components/courier/use-thread-start.ts": [
    4,
    "The named composer anchor is the currently open thread and its retained bot.",
  ],
  "components/epic-canvas/comm-graph/use-comm-graph-snapshot.ts": [
    3,
    "The graph holds chat endpoints from its visible communication pages until the snapshot is dropped.",
  ],
  "components/epic-canvas/hooks/use-epic-route-synchronization.ts": [
    7,
    "Explicit links take the foreground hold. Remaining lookups are applied to drawn records, existing canvas tabs, or initial bot candidates.",
  ],
  "components/epic-canvas/hooks/use-initial-chat-handoff.ts": [
    2,
    "A handoff checks the first conversation this window just created. Its creation remains retained until it lands.",
  ],
  "components/epic-canvas/mobile/switcher-browsers-list.tsx": [
    1,
    "The coalesced driver hook retains the displayed browser drivers before the switcher reads its map.",
  ],
  "components/epic-canvas/panels/epic-chat-backup-status.ts": [
    3,
    "The publisher supplies the last write time. The projection is a fallback for the old backup reply, predating short lists.",
  ],
  "components/epic-canvas/sidebar/epic-browser-sidebar.tsx": [
    2,
    "Each visible tab holds its coalesced driver IDs, including rows with multiple drivers.",
  ],
  "components/settings/panels/permissions/activity-tab.tsx": [
    1,
    "A decision has no task ID. If a live title is already known this uses it, otherwise the decision's recorded title is shown.",
  ],
  "components/task-bots/chat-rows.ts": [
    2,
    "This is the row accessor used by named holders, drawn inventories and the replica. Each caller owns the lookup scope.",
  ],
  "components/task-bots/task-panel/task-panel-open.ts": [
    2,
    "The desktop drag comes from a mounted task row or chat tab. Omitted rows cannot initiate this drag.",
  ],
  "components/task-bots/task-panel/use-panel-set-aside.ts": [
    2,
    "Acts on a visible conversation row with its task panel evidence.",
  ],
  "components/task-bots/task-panel/use-thread-drop.ts": [
    2,
    "The row is the source or target of a gesture from a mounted task row or chat tab.",
  ],
  "components/task-bots/task-panel/when-task-chat-ready.ts": [
    2,
    "Waits for the just-opened task tab and the named chat that tab owns.",
  ],
  "components/task-bots/use-task-chat-mark.ts": [
    1,
    "The cloud row is already known; the local parent lookup concerns its bot or thread.",
  ],
  "components/task-move/task-move-setup-strip.tsx": [
    1,
    "The move dialog passes the bot lookup from its inventory-backed review.",
  ],
  "components/whats-new/whats-new-bot-watcher.tsx": [
    1,
    "Checks the bot opened by the What's New surface.",
  ],
  "hooks/bot-connectors/use-owning-bot-key.ts": [
    1,
    "A connector uses the retained owning bot, which the short list includes.",
  ],
  "hooks/chats/deleted-chat-tile-observer.ts": [
    4,
    "Deletion observation is scoped to mounted canvas tiles held by the task tab reader.",
  ],
  "hooks/chats/use-continued-chat.ts": [
    1,
    "The explicit continuation holds the alias and then the original chat. Candidate enumeration uses a whole answer when required.",
  ],
  "hooks/chats/use-hold-task-chats.ts": [
    2,
    "This is the shared ancestry reader. It retains each discovered parent until its roots leave.",
  ],
  "hooks/chats/use-published-chat-live-conversion.ts": [
    2,
    "Checks a saved published tile, whose active chat is held by the tab and continuation readers.",
  ],
  "hooks/epic/use-chat-write-route.ts": [
    4,
    "Uses the owner and host of the named tab or explicitly opened chat to select the write route.",
  ],
  "hooks/epic/use-epic-chat-mutations.ts": [
    4,
    "Chat mutations keep the exact named record or its mounted row while the action runs.",
  ],
  "hooks/host/use-running-agents.ts": [
    2,
    "The running feed names the IDs. The task activity reader holds them while they appear.",
  ],
  "hooks/task-move/use-task-move-reads.ts": [
    1,
    "The open move review computes names and providers from a reactive whole answer requested after opening.",
  ],
  "lib/bots-in-tasks/bot-tabs.ts": [
    1,
    "Enumerates and attaches the task's bot rows.",
  ],
  "lib/bots-in-tasks/chat-title-kind-for-task.ts": [
    1,
    "A surface reads the displayed chat's classification, or its retained bot and thread ancestry.",
  ],
  "lib/bots-in-tasks/first-send.ts": [
    2,
    "The first send targets the open draft or the conversation it just created.",
  ],
  "lib/bots-in-tasks/open-task-pane.ts": [
    3,
    "The task pane displays or has just created this exact chat and retains it after opening.",
  ],
  "lib/bots-in-tasks/start-thread.ts": [
    10,
    "Reads the bot, displayed thread or the source conversation held by its tab.",
  ],
  "lib/bots-in-tasks/use-chat-powers.ts": [
    2,
    "Computes actions for the mounted chat or an already displayed task row.",
  ],
  "lib/canvas/tile-open/tile-to-save.ts": [
    2,
    "Compares the held live and drawn copies of the tile currently being saved.",
  ],
  "lib/chats/chat-row-untold.ts": [
    1,
    "Determines whether an explicitly opened or mounted chat still awaits its row.",
  ],
  "lib/chats/ensure-chats-held.ts": [
    7,
    "The central named reader distinguishes a held copy, a row still arriving and a projected chat.",
  ],
  "lib/chats/held-chat-public-id.ts": [
    2,
    "Resolves the public ID of a chat already held by its tab, visible row or named action.",
  ],
  "lib/chats/thread-from-thread-message.ts": [
    2,
    "The excerpt starts a thread from a message in the displayed, retained transcript.",
  ],
  "lib/epic-selectors.ts": [
    1,
    "Checks the mounted chat tab while its known row is reaching the projection.",
  ],
  "lib/notifications/payload.ts": [
    1,
    "The link holds its chat through the foreground read; terminal and non-chat alternatives keep their prior evidence.",
  ],
  "lib/task-bots/bot-leaving.ts": [
    1,
    "Waits for the displayed bot to leave after a role or delete action.",
  ],
  "providers/open-chat-rows-context.ts": [
    1,
    "Supplies row data to callers which hold the IDs they display.",
  ],
  "stores/epics/open-epic/chats-ahead.ts": [
    1,
    "Replica code compares the live record with its currently drawn row during publication.",
  ],
};

it("accounts for IDs looked up in a list or a map derived from the projection", () => {
  const files = execFileSync(
    "git",
    [
      "grep",
      "--untracked",
      "-l",
      "-E",
      ["chats[?]?\\.byId", ...INVENTORY_READERS].join("|"),
      "--",
      APP,
    ],
    { cwd: ROOT, encoding: "utf8", maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES },
  )
    .split("\n")
    .filter(
      (file) =>
        /\.tsx?$/.test(file) && !/\/(?:__tests__|test-support)\//.test(file),
    );
  const program = ts.createProgram(
    files.map((file) => path.join(ROOT, file)),
    {
      noLib: true,
      noResolve: true,
      jsx: ts.JsxEmit.Preserve,
    },
  );
  const checker = program.getTypeChecker();
  const changed: string[] = [];
  const found = new Set<string>();
  for (const file of files) {
    const source = program.getSourceFile(path.join(ROOT, file));
    if (source === undefined) throw new Error(`Could not read ${file}`);
    const lines = fileInventoryLookups(source, checker);
    if (lines.length === 0) continue;
    const name = file.slice(APP.length);
    found.add(name);
    const expected = DERIVED_READS[name]?.[0] ?? 0;
    if (expected !== lines.length)
      changed.push(
        `${name} (${lines.join(", ")}): ${lines.length} lookups, expected ${expected}`,
      );
  }
  for (const name of Object.keys(DERIVED_READS)) {
    if (!found.has(name))
      changed.push(`${name} no longer looks up inventory IDs`);
  }
  expect(changed).toEqual([]);
});
