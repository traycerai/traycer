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
