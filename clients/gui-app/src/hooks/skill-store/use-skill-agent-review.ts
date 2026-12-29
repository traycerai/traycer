import { hostOptionPickerGroup } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import {
  canStartHostDraft,
  useStartHostLandingDraft,
} from "@/hooks/host/use-start-host-landing-draft";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { skillReviewNode, type SkillReview } from "@/lib/composer/skill-review";
import { isMobileApp } from "@/lib/mobile-app";

export interface SkillAgentReviewLauncher {
  /** Hidden on phone (`isMobileApp()`). */
  readonly hidden: boolean;
  /** True when at least one of the person's own hosts is online and reachable. */
  readonly available: boolean;
  /** Opens a new folderless unsent chat on one of the person's own online hosts with `request` prefilled and `review` attached. */
  readonly launch: (request: string, review: SkillReview | null) => boolean;
}

/**
 * A host the person owns and may start work on. A row can come without its
 * owner. A sandbox is then not taken as the person's own, and a computer only
 * when it is of the personal kind: a team's is a `machine`.
 */
function isOwnHost(entry: HostScopeOption): boolean {
  switch (hostOptionPickerGroup(entry, false)) {
    case "personal":
      return entry.kind === "personal";
    case "sandbox":
    case "agent-sandbox":
      return entry.sandbox?.ownerKind === "user";
    case "team-computer":
    case "hidden":
      return false;
  }
}

/**
 * Shared own-host selector and folderless draft launcher for "Review with an
 * agent" and "Merge with an agent".
 *
 * Selects the person's active online host, else their first online computer,
 * else an awake sandbox they created, else one an agent created — never a
 * team's host — and opens a new unsent chat with no folder attached.
 */
export function useSkillAgentReview(): SkillAgentReviewLauncher {
  const scope = usePersonalHostScope();
  const leases = useHostLeases();
  const authorityAttached = useSelectionAuthorityAttached();
  const reachable = scope.hosts.filter(
    (entry) =>
      isOwnHost(entry) &&
      entry.connectable &&
      !entry.settingUp &&
      (entry.health.state === "online" ||
        entry.health.state === "reported-reachable") &&
      canStartHostDraft(entry.hostId, authorityAttached, leases, true),
  );
  const host =
    reachable.find((entry) => entry.isActive) ??
    reachable.find((entry) => entry.sandbox === null) ??
    reachable.find(
      (entry) => hostOptionPickerGroup(entry, false) === "sandbox",
    ) ??
    reachable.at(0);
  const startDraft = useStartHostLandingDraft(host?.hostId ?? null, true, {
    restoreWorkspace: false,
  });
  const available = host !== undefined;
  const launch = (request: string, review: SkillReview | null): boolean => {
    if (!available) return false;
    return startDraft({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: request }],
        },
        ...(review === null ? [] : [skillReviewNode(review)]),
      ],
    });
  };
  return {
    hidden: isMobileApp(),
    available,
    launch,
  };
}
