import type { ReactNode } from "react";
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { useNewSkillsSettingChange } from "@/hooks/skill-store/use-new-skills-setting-mutation";
import {
  useSkillListQuery,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { InfoTip } from "./info-tip";

/**
 * How a new skill starts in the picked environment, in the Skills page's ⋯
 * menu. Reads the page's shared list query only while the menu is open, so the
 * header never fires a list read outside `CloudPageFrame`'s boundary.
 */
export function NewSkillsMenuSection(props: {
  readonly environment: SkillsPickEnvironment;
}): ReactNode {
  const { environmentId } = props.environment;
  const change = useNewSkillsSettingChange(environmentId);
  // Counted by key, not by this hook: the menu unmounts on close, and a
  // reopened one must not offer a second choice while the first is on its way.
  const { userId } = useSkillStoreViewer();
  const changing =
    useIsMutatingOf({
      mutationKey: skillStoreMutationKeys.newSkills(userId, environmentId),
    }) > 0;
  const list = useSkillListQuery(environmentId).data;
  if (list === undefined || list === null) return null;
  const locked = !list.reviewer || changing;
  return (
    <>
      <DropdownMenuLabel>
        <span className="flex items-center gap-1.5">
          New skills in {props.environment.name}
          {list.reviewer ? null : (
            <InfoTip label="Only admins change this." mark="info" side="top" />
          )}
        </span>
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={list.newSkillsFrozen ? "frozen" : "self-evolving"}
        onValueChange={(value) => change.mutate(value === "frozen")}
      >
        <DropdownMenuRadioItem
          value="self-evolving"
          disabled={locked}
          className="items-start"
        >
          <span className="flex min-w-0 flex-col">
            <span>Self-evolving</span>
            <span className="text-ui-xs text-muted-foreground">
              Agents use a new skill at once.
            </span>
          </span>
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem
          value="frozen"
          disabled={locked}
          className="items-start"
        >
          <span className="flex min-w-0 flex-col">
            <span>Frozen</span>
            <span className="text-ui-xs text-muted-foreground">
              {props.environment.personal
                ? "A new skill waits for you before any agent uses it."
                : "A new skill waits for an admin before any agent uses it."}
            </span>
          </span>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  );
}
