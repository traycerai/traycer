import { use } from "react";
import { cn } from "@/lib/utils";
import { AttentionContext, ChooserAttentionItems } from "./task-attention";

/**
 * Kept apart from the scope that works its items out: the website's demo draws
 * the phone's category tabs, and with them this dot, without the app's stores.
 *
 * Items come ordered by tone, so the first one in any of the panels is the most
 * pressing.
 */
export function AttentionDot({ panelIds }: { panelIds: readonly string[] }) {
  const items = use(ChooserAttentionItems) ?? use(AttentionContext).items;
  const panels = { chat: "bots", artifact: "artifacts", terminal: "terminals" };
  const item = items.find((entry) => panelIds.includes(panels[entry.kind]));
  if (!item) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "absolute -end-0.5 -top-0.5 size-1.5 rounded-full",
        {
          "needs-you": "bg-warning",
          failed: "bg-destructive",
          unread: "bg-info",
        }[item.tone],
      )}
    />
  );
}
