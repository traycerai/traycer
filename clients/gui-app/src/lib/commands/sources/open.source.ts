/**
 * "Open into target" source. Emits the opener's category entries ONLY when the
 * palette is bound to a target group (`ctx.targetGroupId !== null`); the global
 * palette never sees them. Each category pushes a sub-page (reusing the shell's
 * sub-page stack); its leaves open into the bound target group via
 * `openTileIntoTargetGroup`.
 *
 * Open fills Workers / Terminals / Artifacts (live projection + pinned
 * creation leaves, default-host bound). It fills Files / Diff (two-step
 * workspace → file).
 */
import { useArtifactsOpenerItems } from "@/lib/commands/sources/open/artifacts-subpage";
import { useBrowserOpenerItems } from "@/lib/commands/sources/open/browser-subpage";
import { useAgentsOpenerItems } from "@/lib/commands/sources/open/agents-subpage";
import { useDiffOpenerItems } from "@/lib/commands/sources/open/diff-subpage";
import { useFilesOpenerItems } from "@/lib/commands/sources/open/files-subpage";
import { useSearchOpenerItems } from "@/lib/commands/sources/open/search-subpage";
import { useSimulatorsOpenerItems } from "@/lib/commands/sources/open/simulators-subpage";
import { useTerminalsOpenerItems } from "@/lib/commands/sources/open/terminals-subpage";
import { commGraphOpenerItem } from "@/lib/commands/sources/open/comm-graph-leaf";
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

export interface OpenerRootGroupSpec {
  readonly id: "conversations" | "workspace" | "tools";
  readonly heading: string;
  readonly itemIds: ReadonlyArray<string>;
}

/**
 * Visual ordering of the empty-pane opener's categorized two-column root grid,
 * declared once by stable command IDs (including both direct leaves).
 */
export const OPENER_ROOT_GROUPS: ReadonlyArray<OpenerRootGroupSpec> = [
  {
    id: "conversations",
    heading: "Conversations",
    itemIds: ["open:category:agents", "open:comm-graph"],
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

const OPENER_ROOT_RANK_BY_ID: ReadonlyMap<string, number> = new Map(
  OPENER_ROOT_GROUPS.flatMap((group) => group.itemIds).map((id, index) => [
    id,
    index,
  ]),
);

/**
 * Orders a list of opener root items into the canonical categorized grid
 * sequence (`Conversations`, `Workspace`, `Tools`), preserving the relative
 * order of any synthetic or unrecognized items after them.
 */
export function orderOpenerRootItems(
  items: ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandItem> {
  return [...items].sort((left, right) => {
    const leftRank = OPENER_ROOT_RANK_BY_ID.get(left.id);
    const rightRank = OPENER_ROOT_RANK_BY_ID.get(right.id);
    if (leftRank !== undefined && rightRank !== undefined) {
      return leftRank - rightRank;
    }
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    return 0;
  });
}

const OPENER_CATEGORIES: ReadonlyArray<OpenerCategory> = [
  {
    // ONE Workers category. `agent`/`agents`/`chat`/`chats` stay as keywords
    // so users who learned the old vocabulary still land here.
    id: "agents",
    title: "Workers",
    keywords: ["worker", "workers", "agent", "agents", "chat", "chats"],
    useItems: useAgentsOpenerItems,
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
  {
    id: "artifacts",
    title: "Artifacts",
    keywords: ["artifact", "spec", "ticket", "story", "review"],
    useItems: useArtifactsOpenerItems,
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
    id: "search",
    title: "Text search",
    keywords: ["search", "text", "grep", "find", "content", "code"],
    useItems: useSearchOpenerItems,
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

const CATEGORY_ENTRIES: ReadonlyArray<CommandItem> =
  OPENER_CATEGORIES.map(makeCategoryEntry);

export const openSource: CommandSource = {
  id: "open",
  getItems: (ctx) =>
    ctx.targetGroupId === null
      ? []
      : // The communication graph is a LEAF, not a category: there is exactly
        // one graph per epic, so a sub-page listing one row would be a wasted
        // step. It also needs no host pick - the tile fans in across hosts.
        orderOpenerRootItems([...CATEGORY_ENTRIES, commGraphOpenerItem(ctx)]),
};
