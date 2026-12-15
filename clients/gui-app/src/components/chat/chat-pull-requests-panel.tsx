import { ArrowUpRight } from "lucide-react";
import { ChatDockAttachedPanelBody } from "@/components/chat/chat-dock-attached-panel";
import {
  CHAT_DOCK_PANEL_LIST,
  CHAT_DOCK_PANEL_ROW,
} from "@/components/chat/chat-dock-panel-row";
import {
  PR_STATE_ICON,
  PR_STATE_TINT_CLASS,
} from "@/components/worktree/worktree-pr-state-palette";
import type { OwnerPrItem } from "@/hooks/pr/use-owner-pr-references";
import { useOpenLink } from "@/lib/links/open-link";
import {
  formatPrStateLabel,
  formatRepoGroupLabel,
  prChecksSummary,
  prRowIdentityLabel,
  prRowTitleText,
} from "@/lib/pr/pr-list-projection";
import { cn } from "@/lib/utils";

export function ChatPullRequestsPanel(props: {
  readonly items: readonly OwnerPrItem[];
}) {
  const openLink = useOpenLink();
  return (
    <ChatDockAttachedPanelBody
      section="pullRequests"
      testId="pull-requests-list"
    >
      <div className={CHAT_DOCK_PANEL_LIST}>
        {props.items.map((pr) => {
          const Icon = PR_STATE_ICON[pr.state];
          const identity = `${formatRepoGroupLabel(pr.base)} ${prRowIdentityLabel(pr)}`;
          const checks = prChecksSummary(pr.checksRollup);
          const title = prRowTitleText(pr);
          return (
            <button
              key={pr.prUrl}
              type="button"
              className={cn(
                CHAT_DOCK_PANEL_ROW,
                "w-full text-left text-ui-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              )}
              onClick={(event) => {
                void openLink(pr.prUrl, "github", event);
              }}
            >
              <Icon
                className={cn("size-4 shrink-0", PR_STATE_TINT_CLASS[pr.state])}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                {title === null ? null : (
                  <span className="block [overflow-wrap:anywhere]">
                    {title}
                  </span>
                )}
                <span className="flex flex-wrap items-center gap-x-2 text-ui-xs text-muted-foreground">
                  <span className="[overflow-wrap:anywhere]">{identity}</span>
                  <span>
                    {pr.isDraft && pr.state === "open"
                      ? "Draft"
                      : formatPrStateLabel(pr.state)}
                  </span>
                  {checks === null ? null : (
                    <span
                      className={cn(
                        checks.tone === "fail" && "text-destructive-foreground",
                        checks.tone === "ok" && "text-success-foreground",
                      )}
                    >
                      Checks · {checks.label}
                    </span>
                  )}
                </span>
              </span>
              <ArrowUpRight
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            </button>
          );
        })}
      </div>
    </ChatDockAttachedPanelBody>
  );
}
