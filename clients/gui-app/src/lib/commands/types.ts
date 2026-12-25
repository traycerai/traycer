/**
 * Framework-free command-palette type definitions. The keybinding
 * module owns keyboard dispatch; this module owns the palette's data
 * shape so sources, the registry, and the dispatcher never import
 * React and stay unit-testable.
 */
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { ActionId } from "@/lib/keybindings/actions";
import type { ChordString } from "@/lib/keybindings/chord";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";

/**
 * Scopes narrow the palette to a subset of items. A leading prefix
 * character in the input (`>`, `#`, `@`, `?` - see `./scopes.ts`)
 * activates a scope; `null` means "show everything". `bots` has no
 * prefix: its rows show only while no scope is active.
 */
export type CommandScope = "actions" | "epics" | "workspaces" | "help" | "bots";

/**
 * Groups map 1:1 to the visual buckets rendered in the palette list.
 * Source authors pick one of these for every item they emit; the
 * renderer groups results by this field.
 */
export type CommandGroupId =
  | "pinned"
  | "recents"
  | "suggested"
  | "actions"
  | "navigation"
  | "epics"
  // An environment's main bot (the starred one), which leads the root list.
  | "mainBots"
  | "bots"
  | "theme"
  | "help"
  // "open" backs the open-into-target opener categories. These items are only
  // emitted when the palette is bound to a target group and are rendered by a
  // dedicated opener root view, not the default group buckets.
  | "open";

/**
 * Runtime context a source sees when asked to emit its items. Built
 * fresh on every palette open / query change so sources stay pure.
 *
 * `focusedComposerKind` is stubbed to `null` in this phase - the
 * composer-scoped source wires it up later.
 */
export interface CommandContext {
  readonly pathname: string;
  readonly router: KeybindingRouter;
  readonly activeTabId: string | null;
  readonly activeEpicId: string | null;
  readonly focusedComposerKind: FocusedComposerKind | null;
  /**
   * The opener's bound canvas tile group, or `null` for the global palette.
   * The "open" source emits its category entries only when this is non-null,
   * and opener leaves route their open through it.
   */
  readonly targetGroupId: string | null;
}

export type FocusedComposerKind = "landing" | "chat-tile";

/**
 * One selectable row in the palette. Sources emit these; the
 * dispatcher runs them. Any item whose `actionId !== null` routes
 * through `dispatchAction(id, router)` so shortcuts and the palette
 * never get out of sync - the single source of truth for what the
 * action does stays inside `src/lib/keybindings/`.
 *
 * Items whose `subpage !== null` push a new cmdk page onto the
 * palette's internal stack on select; `run` is ignored in that
 * case. Used by the composer source's "Switch model" / "Switch
 * provider" / "Select PC" items so users drill one level into a
 * picker without leaving the palette.
 */
/** Parent bot presentation metadata for a thread row in the pane opener. */
export interface OpenerChatParentMeta {
  /** Resolved parent bot chat id, or `null` when the parent bot is unavailable. */
  readonly botChatId: string | null;
  /** Saved mascot appearance for a local bot, or `null` for cloud / fallback. */
  readonly appearance: ChatAppearance | null;
  /** Parent bot display name, or `"Bot unavailable"`. */
  readonly label: string;
}

/** Shared chat presentation metadata for the pane opener's Bots, Threads, and Workers pages. */
export interface OpenerChatRowMeta {
  readonly kind: "bot" | "thread" | "worker" | "legacy-chat";
  /** Chat id used for mascot derivation (local id or cloud chatId). */
  readonly chatId: string;
  /** The chat's task, or `null` where the row names none. */
  readonly taskId: string | null;
  /** Saved mascot appearance for a local bot, or `null` for cloud / non-bots. */
  readonly appearance: ChatAppearance | null;
  /** Non-viewer owner label (collaborator name, `"Teammate"`, or `"Team computer"`), or `null`. */
  readonly ownerLabel: string | null;
  /** Whether this row itself is archived (`archivedAt !== null` or cloud `isArchived`). */
  readonly archived: boolean;
  /** Local activity tier (`"idle"` for cloud-only rows). */
  readonly activity: "turn" | "background" | "idle";
  /** Parent bot metadata for threads; `null` for non-threads. */
  readonly parentBot: OpenerChatParentMeta | null;
}

export interface CommandItem {
  readonly id: string;
  readonly label: string;
  readonly description: string | null;
  readonly keywords: ReadonlyArray<string>;
  readonly group: CommandGroupId;
  readonly scope: CommandScope;
  readonly shortcut: ChordString | null;
  readonly actionId: ActionId | null;
  readonly run: CommandRun;
  readonly subpage: CommandSubpage | null;
  /**
   * Trailing badge text for an "open existing" row whose resolved host
   * differs from the active host (e.g. a chat/terminal listed from a
   * non-active host) - `SubpageView` renders it, everything else ignores it.
   * Deliberately optional (unlike every other field here) rather than
   * `string | null` so the ~20 unrelated command sources that build plain
   * `CommandItem` literals don't need a no-op `hostBadge: null` added.
   */
  readonly hostBadge?: string;
  /**
   * Trailing muted text on a root row: the qualifier its label leaves out
   * (the team a bot is in). Optional for the same reason as `hostBadge`.
   */
  readonly hint?: string;
  /**
   * Trailing context text, rendered by sub-pages as a badge.
   *
   * Two uses, and they are not the same thing. On a NON-ACTIONABLE row it is
   * the reason ("resolving", "unavailable"), so a workspace that cannot be
   * opened is not mistaken for a selectable directory — `disabled` is what
   * makes the row inert, this only says why. On an ACTIONABLE row it is the
   * qualifier that makes an ambiguous label readable: Settings has two sections
   * named "Diagnostics", one per scope, and this sub-page renders a flat list
   * with none of the group headings the sidebar uses to tell them apart.
   */
  readonly statusBadge?: string;
  /**
   * Prevent selection in cmdk while retaining the row as contextual feedback.
   */
  readonly disabled?: boolean;
  /** Recheck dispatch-time availability for an item backed by live evidence. */
  readonly readDisabled?: () => boolean;
  /** Browser destinations keep the gesture tied to one row and its displayed wake terms. */
  readonly browserHostGestureKey?: string;
  /** Keep the current picker mounted for an inline action such as Retry. */
  readonly keepOpen?: boolean;
  /**
   * The query the serving computer matched this row for, by its own rule (an
   * artifact title hit). Ranked under that query, the row is never dropped:
   * where the palette's scorer finds no match, it ranks below every match.
   */
  readonly matchedFor?: string;
  /** Resolved bot mascot for root "Bots" rows, read from the source's live projection. */
  readonly botMark?: {
    readonly taskId: string;
    readonly chatId: string;
    readonly appearance: ChatAppearance | null;
  };
  /** Agent-tree presentation metadata used by the Workers opener. */
  readonly agentTreeRow?: {
    readonly nodeId: string;
    readonly depth: number;
    readonly ancestorIds: ReadonlyArray<string>;
    readonly hasChildren: boolean;
    readonly activity: "turn" | "background" | "idle";
  };
  /** Chat presentation metadata used by the Bots, Threads, and Workers openers. */
  readonly openerChatRow?: OpenerChatRowMeta;
  /**
   * Non-selectable status notice for an empty, loading, or failed opener
   * sub-page, or for a list shown cut short. The opener's root search leaves
   * every notice out.
   */
  readonly statusNotice?: "loading" | "error" | "empty" | "truncated";
  /**
   * The row after a host's title search matches that loads its next page:
   * `loading` while that page is on its way, `failed` when it did not come.
   */
  readonly searchContinuation?: "available" | "loading" | "failed";
  /** The row under a failed title search's notice that asks it again. */
  readonly searchRetry?: true;
  /** Artifact-tree presentation metadata used by the Artifacts opener. */
  readonly artifactTreeRow?: {
    readonly epicId: string;
    readonly nodeId: string;
    readonly depth: number;
    readonly ancestorIds: ReadonlyArray<string>;
    readonly hasChildren: boolean;
    readonly kind: EpicArtifactKind;
    readonly status: number | null;
  };
  /** Directory/file presentation metadata for Files and Git Diff results. */
  readonly pathTreeRow?: {
    readonly treeId: string;
    readonly nodeId: string;
    readonly depth: number;
    readonly ancestorIds: ReadonlyArray<string>;
    readonly hasChildren: boolean;
    readonly kind: "directory" | "file";
    readonly path: string;
    readonly displayPath: string;
    readonly gitStatus?:
      | "modified"
      | "added"
      | "deleted"
      | "renamed"
      | "copied"
      | "untracked"
      | "conflicted";
  };
}

/**
 * Named sub-page description - the palette pushes this onto its
 * stack when a subpage-bearing item is selected, then renders only
 * this page's items until the user backs out (Esc pops one level).
 *
 * `useItems` is a hook (same rules as `ReactCommandSource.useItems`)
 * so sub-page content can reactively track store state like the
 * enabled providers list or the currently-selected model.
 */
export interface CommandSubpage {
  readonly id: string;
  readonly title: string;
  readonly useItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>;
}

/**
 * Item handler. Synchronous or asynchronous; the dispatcher awaits
 * the returned promise (if any) before closing the palette and
 * recording the use. Throwing is treated as "the action failed" -
 * dispatch logs + swallows so the palette can't crash the shell.
 */
export type CommandRun = (ctx: CommandContext) => void | Promise<void>;

/**
 * A source plugs into the registry by exporting a `CommandSource`.
 * Pure sources are synchronous and framework-free - they cannot
 * call React hooks. Use `ReactCommandSource` when items depend on
 * data only available through a hook (TanStack Query, store
 * subscriptions, etc).
 */
export interface CommandSource {
  readonly id: string;
  readonly getItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>;
}

/**
 * A React-aware source. `useItems` is a hook - follows the rules of
 * hooks, must always be called unconditionally. The registry lists
 * these separately so the palette aggregator can call each hook
 * exactly once per render.
 */
export interface ReactCommandSource {
  readonly id: string;
  readonly useItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>;
}
