import type { ReactNode } from "react";
import { UnreadCountBadge } from "@/components/notifications/unread-count-badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSkillsWaitingCounts } from "@/hooks/skill-store/use-skills-waiting-counts";

/**
 * The Skills entry's number in the settings sidebar: every change waiting
 * for this person to decide, in every environment they belong to.
 */
export function SkillsSidebarCount(): ReactNode {
  let count = 0;
  for (const waiting of useSkillsWaitingCounts().values()) count += waiting;
  if (count === 0) return null;
  return (
    <TooltipWrapper
      label="Changes waiting for you to decide, in every environment."
      side="right"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">
        <UnreadCountBadge
          count={count}
          size="sm"
          testId="settings-skills-waiting-count"
          corner={null}
          noun="waiting"
        />
      </span>
    </TooltipWrapper>
  );
}
