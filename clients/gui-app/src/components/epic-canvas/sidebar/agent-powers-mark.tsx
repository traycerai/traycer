import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { LazySidebarTooltipWrapper } from "@/components/epic-canvas/sidebar/lazy-sidebar-hover";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import {
  chatPowersNotice,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";

/**
 * The mark on an Agents-tree row whose chat is read-only or set aside for a
 * reason: the Bots tab's lock, with the chat's own notice as its tooltip,
 * placed like the row's other glyph tooltips.
 * Decorative for assistive technology: the row button's `aria-label` carries
 * the row line instead, since a labelled button replaces its subtree as the
 * accessible name.
 */
export function AgentPowersMark(props: {
  /** `null` draws nothing. */
  readonly powers: Exclude<ChatPowers, "full"> | null;
  /** The row's chat, whose kind the notice names it by ("This bot …"). */
  readonly chatId: string;
  readonly testId: string;
}): ReactNode {
  const placement = useColumnOverlayPlacement("row");
  const chatKind = useChatTitleKind(props.chatId);
  if (props.powers === null) return null;
  return (
    <LazySidebarTooltipWrapper
      label={chatPowersNotice(props.powers, chatKind)}
      side={placement?.side ?? "right"}
      sideOffset={undefined}
      align={placement?.align}
    >
      <Lock
        className="size-3 shrink-0 text-muted-foreground"
        data-testid={props.testId}
        data-chat-powers={props.powers}
        aria-hidden
      />
    </LazySidebarTooltipWrapper>
  );
}
