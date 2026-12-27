/**
 * Opener **Bots** and **Threads** sub-pages.
 *
 * Both consume the single shared chat partition from `chats-subpage.ts` so
 * classification, publication folding and parent-bot resolution stay
 * consistent across individual pickers and root deep search.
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
