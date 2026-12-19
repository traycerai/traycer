import { hostOptionPickerGroup } from "@/components/settings/host-scope/host-option-model";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import {
  canStartHostDraft,
  useStartHostLandingDraft,
} from "@/hooks/host/use-start-host-landing-draft";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { isMobileApp } from "@/lib/mobile-app";

export interface SkillAgentReviewLauncher {
  /** Hidden on phone (`isMobileApp()`). */
  readonly hidden: boolean;
  /** True when at least one personal computer is online and reachable. */
  readonly available: boolean;
  /** Opens a new folderless unsent chat on the person's online personal computer with `request` prefilled. */
  readonly launch: (request: string) => boolean;
}

/**
 * Shared personal-computer selector and folderless draft launcher for
 * "Review with an agent" and "Merge with an agent".
 *
 * Selects the person's active online personal computer (`kind === "personal"`),
 * else their first online personal computer — never a team sandbox or team
 * computer — and opens a new unsent chat with no folder attached.
 */
export function useSkillAgentReview(): SkillAgentReviewLauncher {
  const scope = usePersonalHostScope();
  const leases = useHostLeases();
  const authorityAttached = useSelectionAuthorityAttached();
  const reachable = scope.hosts.filter(
    (entry) =>
      entry.kind === "personal" &&
      hostOptionPickerGroup(entry, false) === "personal" &&
      entry.connectable &&
      !entry.settingUp &&
      (entry.health.state === "online" ||
        entry.health.state === "reported-reachable") &&
      canStartHostDraft(entry.hostId, authorityAttached, leases, true),
  );
  const host = reachable.find((entry) => entry.isActive) ?? reachable.at(0);
  const startDraft = useStartHostLandingDraft(host?.hostId ?? null, true, {
    restoreWorkspace: false,
  });
  const available = host !== undefined;
  const launch = (request: string): boolean => {
    if (!available) return false;
    return startDraft({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: request }],
        },
      ],
    });
  };
  return {
    hidden: isMobileApp(),
    available,
    launch,
  };
}
