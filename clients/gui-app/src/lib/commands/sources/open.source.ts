/**
 * "Open into target" source. Emits the opener's category entries ONLY when the
 * palette is bound to a target group (`ctx.targetGroupId !== null`); the global
 * palette never sees them. Each category pushes a sub-page (reusing the shell's
 * sub-page stack); its leaves open into the bound target group via
 * `openTileIntoTargetGroup`.
 *
 * The visual root layout (Conversations, Workspace, Tools) is defined once by
 * stable item IDs in `OPENER_ROOT_GROUPS`, including both direct leaves
 * (`open:comm-graph` and `open:deleted-artifacts`).
 */
import {
  useAgentsOpenerItems,
  useBotsOpenerItems,
  useThreadsOpenerItems,
} from "@/lib/commands/sources/open/agents-subpage";
import { useArtifactsOpenerItems } from "@/lib/commands/sources/open/artifacts-subpage";
import { useBrowserOpenerItems } from "@/lib/commands/sources/open/browser-subpage";
import { commGraphOpenerItem } from "@/lib/commands/sources/open/comm-graph-leaf";
import { useDiffOpenerItems } from "@/lib/commands/sources/open/diff-subpage";
import { useFilesOpenerItems } from "@/lib/commands/sources/open/files-subpage";
import { useSearchOpenerItems } from "@/lib/commands/sources/open/search-subpage";
import { useSimulatorsOpenerItems } from "@/lib/commands/sources/open/simulators-subpage";
import { useTerminalsOpenerItems } from "@/lib/commands/sources/open/terminals-subpage";
import type {
  CommandContext,
  CommandItem,
  CommandSource,
  CommandSubpage,
} from "@/lib/commands/types";

interface OpenerCategory {
  readonly id: string;
  readonly title: string;
  readonly keywords: ReadonlyArray<string>;
  readonly useItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>;
}

interface OpenerRootGroup {
  readonly id: "conversations" | "workspace" | "tools";
  readonly heading: string;
  readonly itemIds: ReadonlyArray<string>;
}

/**
 * Single source of truth for the pane opener's categorized two-column root
 * layout, ordered left-to-right across each row, then down.
 */
export const OPENER_ROOT_GROUPS: ReadonlyArray<OpenerRootGroup> = [
  {
    id: "conversations",
    heading: "Conversations",
    itemIds: [
      "open:category:bots",
      "open:category:threads",
      "open:category:agents",
      "open:comm-graph",
    ],
  },
  {
    id: "workspace",
    heading: "Workspace",
    itemIds: [
      "open:category:files",
      "open:category:diff",
      "open:category:artifacts",
      "open:deleted-artifacts",
    ],
  },
  {
    id: "tools",
    heading: "Tools",
    itemIds: [
      "open:category:terminals",
      "open:category:browser",
      "open:category:search",
      "open:category:simulators",
    ],
  },
];

const OPENER_CATEGORIES: ReadonlyArray<OpenerCategory> = [
  {
    id: "bots",
    title: "Bots",
    keywords: ["bot", "bots", "chat", "chats", "agent", "agents"],
    useItems: useBotsOpenerItems,
  },
  {
    id: "threads",
    title: "Threads",
    keywords: ["thread", "threads", "chat", "chats"],
    useItems: useThreadsOpenerItems,
  },
  {
    // Stable id `open:category:agents` / `open:agents` kept for Workers;
    // `agent`/`agents`/`chat`/`chats` stay as synonyms.
    id: "agents",
    title: "Workers",
    keywords: ["worker", "workers", "agent", "agents", "chat", "chats"],
    useItems: useAgentsOpenerItems,
  },
  {
    id: "files",
    title: "Files",
    keywords: ["file", "files"],
    useItems: useFilesOpenerItems,
  },
  {
    id: "diff",
    title: "Diff",
    keywords: ["diff", "changes"],
    useItems: useDiffOpenerItems,
  },
  {
    id: "artifacts",
    title: "Artifacts",
    keywords: ["artifact", "spec", "ticket", "story", "review"],
    useItems: useArtifactsOpenerItems,
  },
  {
    id: "terminals",
    title: "Terminals",
    keywords: ["terminal", "terminals", "shell"],
    useItems: useTerminalsOpenerItems,
  },
  {
    id: "browser",
    title: "Browser",
    keywords: ["browser", "web", "page"],
    useItems: useBrowserOpenerItems,
  },
  {
    id: "search",
    title: "Text search",
    keywords: ["search", "text", "grep", "find", "content", "code"],
    useItems: useSearchOpenerItems,
  },
  {
    id: "simulators",
    title: "Mobile simulators",
    keywords: [
      "simulator",
      "emulator",
      "mobile",
      "ios",
      "android",
      "phone",
      "device",
    ],
    useItems: useSimulatorsOpenerItems,
  },
];

function makeCategorySubpage(category: OpenerCategory): CommandSubpage {
  return {
    id: `open:${category.id}`,
    title: category.title,
    useItems: category.useItems,
  };
}

function makeCategoryEntry(category: OpenerCategory): CommandItem {
  return {
    id: `open:category:${category.id}`,
    label: category.title,
    description: null,
    keywords: category.keywords,
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: makeCategorySubpage(category),
    run: () => undefined,
  };
}

const CATEGORY_ENTRY_BY_ID = new Map<string, CommandItem>(
  OPENER_CATEGORIES.map((category) => {
    const entry = makeCategoryEntry(category);
    return [entry.id, entry];
  }),
);

/**
 * Orders root opener items in visual reading order (left-to-right across each
 * row, then down), placing `open:deleted-artifacts` into its Workspace slot
 * and preserving any extra items at the end.
 */
export function orderOpenerRootItems(
  items: ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandItem> {
  const byId = new Map(items.map((item) => [item.id, item]));
  const placedIds = new Set<string>();
  const ordered: CommandItem[] = [];
  for (const group of OPENER_ROOT_GROUPS) {
    for (const id of group.itemIds) {
      const item = byId.get(id);
      if (item === undefined) continue;
      placedIds.add(id);
      ordered.push(item);
    }
  }
  for (const item of items) {
    if (!placedIds.has(item.id)) ordered.push(item);
  }
  return ordered;
}

export const openSource: CommandSource = {
  id: "open",
  getItems: (ctx) => {
    if (ctx.targetGroupId === null) return [];
    const commGraph = commGraphOpenerItem(ctx);
    const items: CommandItem[] = [];
    for (const group of OPENER_ROOT_GROUPS) {
      for (const id of group.itemIds) {
        if (id === commGraph.id) {
          items.push(commGraph);
          continue;
        }
        const entry = CATEGORY_ENTRY_BY_ID.get(id);
        if (entry !== undefined) items.push(entry);
      }
    }
    return items;
  },
};
