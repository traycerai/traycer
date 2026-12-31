import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * This census protects the projection as the one place that splits a thread's
 * raw stored parent (its origin) from its operational parent (its bot), and
 * the session record's parent being read only where a thread is routed to its
 * bot. It checks files and literal TS/TSX spellings: aliasing `state.chat`,
 * non-TS/TSX files, other packages, and extra reads inside already-allowed
 * files are outside the scan. The raw-field search also counts comments,
 * declarations, and writes.
 */
const guiAppSrc = path.resolve(import.meta.dirname, "../../../..");

type ParentReaderClass =
  | "projection"
  | "sync"
  | "merge"
  | "pending"
  | "first-role"
  | "teammate"
  | "exists-only"
  | "privacy-ancestry"
  | "task-move-plan"
  | "worker-only"
  | "old-tree"
  | "place-request"
  | "card-agent"
  | "card-contract"
  | "held-cards"
  | "routed";

const classMeaning: Record<ParentReaderClass, string> = {
  projection: "splits the raw origin from the operational parent",
  sync: "copies the raw row into the cloud summary unchanged",
  merge: "compares raw rows and keeps the stored parent",
  pending: "carries the parent submitted by an in-flight creation",
  "first-role":
    "works out where the chats of a task that still migrates will stand: a worker under its stored parent, a thread under its bot",
  teammate:
    "reads a cloud row using its own facts: its classification, or its stored parent as its display origin",
  "exists-only":
    "checks parent existence; its raw-parent forest has no production caller and would group a thread under its origin, so normalize before reuse",
  "privacy-ancestry":
    "walks the cloud privacy hierarchy using parent only for non-thread descendants",
  "task-move-plan":
    "mirrors the server task-move plan's stored-parent tree selection",
  "worker-only": "reads the parent only to place workers",
  "old-tree":
    "draws a task that still migrates as it was, each chat under its stored parent",
  "place-request":
    "names the parent a role change asks for; reads the operational parent and origin of rows",
  "card-agent":
    "gives an agent known only by its card the operational parent: a thread is followed to its bot",
  "card-contract": "declares the card's stored parent in the shared feed type",
  "held-cards":
    "follows a card's stored parent only to keep the cards above it held",
  routed: "routes a thread fork under its bot; other chats use session parent",
};
const classGuide = Object.entries(classMeaning)
  .map(([readerClass, meaning]) => `${readerClass}: ${meaning}`)
  .join("; ");

const expectedReaders: Record<string, ParentReaderClass> = {
  "components/chat-role-change/make-role-dialog.tsx": "place-request",
  "components/chat/composer/picker/task-bot-mention-entries.ts": "teammate",
  "components/epic-canvas/renderers/chat-draft-tile.tsx": "pending",
  "components/layout/tabs/side-strip/task-hover-card.tsx": "worker-only",
  "components/migration-lesson/wait-pairs.ts": "old-tree",
  "components/task-bots/task-panel/cloud-chat-roles.ts": "teammate",
  "components/task-bots/task-panel/teammate-task-chats.ts": "teammate",
  "components/task-bots/use-task-chat-mark.ts": "exists-only",
  "hooks/chats/use-epic-chat-records.ts": "sync",
  "hooks/epic/use-epic-chat-mutations.ts": "pending",
  "hooks/task-move/use-task-move-reads.ts": "task-move-plan",
  "lib/chat-choices/chat-places.ts": "first-role",
  "lib/chat-role-change/role-change-store.ts": "place-request",
  "lib/chat-role-change/worker-thread-place.ts": "place-request",
  "lib/chats/chat-privacy-hierarchy.ts": "privacy-ancestry",
  "lib/chats/cloud-chat-list-cache.ts": "merge",
  "lib/chats/unified-chat-list.ts": "exists-only",
  "lib/comm-graph/comm-graph-cards.ts": "card-agent",
  "lib/comm-graph/held-feed.ts": "card-contract",
  "lib/comm-graph/held-stretch.ts": "held-cards",
  "lib/task-move/task-move-overview.ts": "task-move-plan",
  "stores/epics/open-epic/pending-chat-creations.ts": "pending",
  "stores/epics/open-epic/projection-helpers.ts": "projection",
  "stores/epics/open-epic/runtime/chat-record-table.ts": "merge",
  "stores/epics/open-epic/runtime/worker/epic-runtime-core-ports.ts": "pending",
};

const productionFiles = readdirSync(guiAppSrc, {
  recursive: true,
  encoding: "utf8",
})
  .filter((entry) => /\.tsx?$/.test(entry))
  .filter((entry) => !entry.split(path.sep).includes("__tests__"))
  .filter((entry) => !entry.split(path.sep).includes("test-support"))
  .filter((entry) => !/\.test\.[^.]+$/.test(entry));

const actualReaders = productionFiles
  .filter((entry) =>
    readFileSync(path.join(guiAppSrc, entry), "utf8").includes("parentChatId"),
  )
  .map((entry) => entry.split(path.sep).join("/"))
  .sort();

const expectedSessionParentReaders: Record<string, ParentReaderClass> = {
  "components/epic-canvas/renderers/chat-tile.tsx": "routed",
};

const sessionParentPatterns = [
  /\.chat\s*(?:\?\s*\.|!\s*\.|\.)\s*parentId\b/,
  /\.chat\s*(?:\?\s*\.\s*|!?\s*)\[\s*["']parentId["']\s*\]/,
  /\bconst\s*\{\s*parentId\s*\}\s*=\s*[\w$]+\.chat\b/,
];
const actualSessionParentReaders = productionFiles
  .filter((entry) =>
    sessionParentPatterns.some((pattern) =>
      pattern.test(readFileSync(path.join(guiAppSrc, entry), "utf8")),
    ),
  )
  .map((entry) => entry.split(path.sep).join("/"))
  .sort();

describe("raw parentChatId readers", () => {
  it("keeps every reader explicitly classified", () => {
    expect(
      actualReaders,
      `Classify the new parentChatId reader in expectedReaders. Classes: ${classGuide}.`,
    ).toEqual(Object.keys(expectedReaders).sort());
  });

  it("keeps every direct subscribed-record parent read classified", () => {
    expect(
      actualSessionParentReaders,
      `Classify the new subscribed-record parent read in expectedSessionParentReaders. Classes: ${classGuide}.`,
    ).toEqual(Object.keys(expectedSessionParentReaders).sort());
  });

  it("matches the literal subscribed-record parent spellings in scope", () => {
    const examples = [
      "state.chat?.parentId",
      "state.chat.parentId",
      'state.chat?.["parentId"]',
      'state.chat["parentId"]',
      'state.chat!["parentId"]',
      "state.chat!.parentId",
      "const { parentId } = state.chat",
      "state.chat \n ?. parentId",
      "state.chat \n . parentId",
    ];

    expect(
      examples.map((example) =>
        sessionParentPatterns.some((pattern) => pattern.test(example)),
      ),
    ).toEqual(examples.map(() => true));
  });
});
