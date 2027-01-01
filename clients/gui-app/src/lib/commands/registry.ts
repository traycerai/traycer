/**
 * Register synchronous, framework-free CommandSource values in SOURCES.
 * Call hook-backed sources directly in useCommandItems to keep hook order
 * stable.
 */
import type {
  CommandContext,
  CommandItem,
  CommandSource,
} from "@/lib/commands/types";
import { themeSource } from "@/lib/commands/sources/theme.source";
import { openSource } from "@/lib/commands/sources/open.source";
const SOURCES: ReadonlyArray<CommandSource> = [themeSource, openSource];

/**
 * Pure items in registration order. useCommandItems adds React sources.
 */
export function getAllItems(ctx: CommandContext): ReadonlyArray<CommandItem> {
  return SOURCES.flatMap((source) => source.getItems(ctx));
}

/**
 * Opener category entries for the in-pane opener. The open source emits them
 * only when `ctx.targetGroupId !== null`, so callers must build a ctx bound to
 * the target pane's group.
 */
export function getOpenerItems(
  ctx: CommandContext,
): ReadonlyArray<CommandItem> {
  return openSource.getItems(ctx);
}
