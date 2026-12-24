import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useNewSkillsSettingChange,
  useNewSkillsSettingChanging,
} from "@/hooks/skill-store/use-new-skills-setting-mutation";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import type { NewSkillsMode } from "@/lib/skill-store/skill-store-answers";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { InfoTip } from "./info-tip";

/** How a new skill starts in the environment, on the page's Settings tab. */
export function NewSkillsControl({
  environment,
}: {
  readonly environment: SkillsPickEnvironment;
}): ReactNode {
  const { environmentId, name, personal } = environment;
  const labelId = useId();
  const valueId = useId();
  const [open, setOpen] = useState(false);
  const change = useNewSkillsSettingChange(environmentId);
  const changing = useNewSkillsSettingChanging(environmentId);
  const list = useSkillListQuery(environmentId);
  const disabled = changing || list.isError;
  const canOpen =
    list.data !== undefined &&
    list.data !== null &&
    list.data.reviewer &&
    !disabled;
  // Clear open state whenever the control can no longer stay open, so a later
  // recovery (such as Retry after a failed re-read) never pops it back open.
  if (open && !canOpen) setOpen(false);
  if (list.data === undefined || list.data === null) return null;

  const { newSkillsMode, reviewer } = list.data;
  const valueLabel = skillModeLabel(newSkillsMode, null);

  if (!reviewer) {
    return (
      <div className="flex min-w-0 max-w-full items-center gap-1.5 text-ui-xs text-muted-foreground">
        <span className="min-w-0 wrap-anywhere">
          New skills in {name} start {valueLabel}
        </span>
        <InfoTip
          label={`New skills created in ${name} start ${valueLabel}. Only admins change this.`}
          mark="info"
          side="bottom"
        />
      </div>
    );
  }

  const menuOpen = open && canOpen;
  const adminTip = personal
    ? `Chooses whether new skills created in ${name} wait for you or apply at once. Existing skills are unchanged.`
    : `Chooses whether new skills created in ${name} wait for an admin or apply at once. Existing skills are unchanged.`;
  const supervisedDescription = personal
    ? "A new skill waits for you before any agent uses it."
    : "A new skill waits for an admin before any agent uses it.";

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-1">
      <span
        id={labelId}
        className="min-w-0 text-ui-xs text-muted-foreground wrap-anywhere"
      >
        New skills in {name}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <DropdownMenu
          open={menuOpen}
          onOpenChange={(next) => {
            if (next && !canOpen) return;
            setOpen(next);
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              aria-labelledby={`${labelId} ${valueId}`}
            >
              <span id={valueId}>{valueLabel}</span>
              {changing ? (
                <MutedAgentSpinner />
              ) : (
                <ChevronDown
                  aria-hidden
                  data-icon="inline-end"
                  className="text-muted-foreground"
                />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[min(90vw,22rem)]">
            <DropdownMenuRadioGroup
              value={newSkillsMode}
              onValueChange={(value) => {
                const next: NewSkillsMode =
                  value === "supervised" ? "supervised" : "self_evolving";
                if (next !== newSkillsMode) change.mutate(next);
              }}
            >
              <DropdownMenuRadioItem
                value="supervised"
                disabled={disabled}
                className="items-start"
              >
                <span className="flex min-w-0 flex-col">
                  <span>{skillModeLabel("supervised", null)}</span>
                  <span className="text-ui-xs text-pretty text-muted-foreground">
                    {supervisedDescription}
                  </span>
                </span>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem
                value="self_evolving"
                disabled={disabled}
                className="items-start"
              >
                <span className="flex min-w-0 flex-col">
                  <span>{skillModeLabel("self_evolving", null)}</span>
                  <span className="text-ui-xs text-pretty text-muted-foreground">
                    Agents use a new skill at once.
                  </span>
                </span>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <InfoTip label={adminTip} mark="info" side="bottom" />
      </span>
    </div>
  );
}
