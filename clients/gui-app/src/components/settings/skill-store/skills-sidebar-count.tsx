import type { ReactNode } from "react";
import { UnreadCountBadge } from "@/components/notifications/unread-count-badge";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import {
  useRereadSkillStoreOnFocus,
  useSkillListQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { reviewableWaitingCount } from "./skill-list-model";

/**
 * The Skills entry's number in the settings sidebar: the changes waiting on
 * skills this person reviews, in the environment Settings shows. It reads the
 * page's own list, so the two never disagree.
 */
export function SkillsSidebarCount(): ReactNode {
  const pick = useEnvironmentPick();
  const personal = usePersonalEnvironment(pick.kind === "personal");
  const personalId = pick.kind === "personal" ? personal.environmentId : null;
  const environmentId = pick.kind === "team" ? pick.environmentId : personalId;
  const list = useSkillListQuery(environmentId);
  useRereadSkillStoreOnFocus(environmentId);
  return (
    <UnreadCountBadge
      count={
        list.data === undefined ? 0 : reviewableWaitingCount(list.data.skills)
      }
      size="sm"
      testId="settings-skills-waiting-count"
      corner={null}
      noun="waiting"
    />
  );
}
