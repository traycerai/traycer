/**
 * Opener **Bots**, **Threads**, and **Workers** sub-pages.
 *
 * All three consume the single shared chat partition from `chats-subpage.ts`
 * so classification, publication folding, parent-bot resolution, and worker
 * tree promotion stay consistent across individual pickers and root deep
 * search.
 */
import { useChatsOpenerItems } from "@/lib/commands/sources/open/chats-subpage";
import type { CommandContext, CommandItem } from "@/lib/commands/types";

export function useBotsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  return useChatsOpenerItems(ctx).bots;
}

export function useThreadsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  return useChatsOpenerItems(ctx).threads;
}

export function useAgentsOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  return useChatsOpenerItems(ctx).workers;
}
