/**
 * Opener **Bots**, **Threads**, and **Workers** sub-pages.
 *
 * All three read the active task's chats through `chats-subpage.ts`, so
 * classification, publication folding, parent-bot resolution, and worker tree
 * promotion stay consistent across individual pickers and root deep search.
 */
import {
  useOpenerChatPageItems,
  type OpenerChatSlice,
} from "@/lib/commands/sources/open/chats-subpage";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
} from "@/lib/commands/types";

export function useBotsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  return useOpenerChatPageItems(ctx, "bots");
}

export function useThreadsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  return useOpenerChatPageItems(ctx, "threads");
}

export function useAgentsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  return useOpenerChatPageItems(ctx, "workers");
}

/** Which chat page `subpage` is; `null` for every other sub-page. */
export function openerChatSliceOf(
  subpage: CommandSubpage,
): OpenerChatSlice | null {
  if (subpage.useItems === useBotsOpenerItems) return "bots";
  if (subpage.useItems === useThreadsOpenerItems) return "threads";
  if (subpage.useItems === useAgentsOpenerItems) return "workers";
  return null;
}
