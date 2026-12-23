import type { ReactNode } from "react";
import { UnreadCountBadge } from "@/components/notifications/unread-count-badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useSkillsWaitingCounts } from "@/hooks/skill-store/use-skills-waiting-counts";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

/**
 * The Skills entry's number in the settings sidebar: changes waiting for this
 * person to decide in the active environment only (and none on a Local pick).
 */
export function SkillsSidebarCount(): ReactNode {
  const sidebarPick = useEnvironmentPick();
  const needsPersonal =
    sidebarPick.kind === "personal" || sidebarPick.kind === "unresolved";
  const personal = usePersonalEnvironment(needsPersonal);
  const waitingCounts = useSkillsWaitingCounts();

  let activeEnvironmentId: string | null = null;
  if (sidebarPick.kind === "team") {
    activeEnvironmentId = sidebarPick.environmentId;
  } else if (needsPersonal) {
    activeEnvironmentId = personal.environmentId;
  }

  const count =
    activeEnvironmentId === null
      ? 0
      : (waitingCounts.get(activeEnvironmentId) ?? 0);
  if (count === 0) return null;
  return (
    <TooltipWrapper
      label="Changes waiting for you to decide."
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
