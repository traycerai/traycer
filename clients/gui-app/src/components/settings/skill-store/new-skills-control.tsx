import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { useNewSkillsSettingChange } from "@/hooks/skill-store/use-new-skills-setting-mutation";
import {
  useSkillListQuery,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { InfoTip } from "./info-tip";

export interface NewSkillsControlHandle {
  readonly open: () => void;
}

/**
 * How a new skill starts in the picked environment, shown on the picker row.
 * Always names the environment even when a task or bot inside it is picked,
 * because the setting applies to the whole environment.
 */
export function NewSkillsControl({
  environment,
  controlRef,
}: {
  readonly environment: SkillsPickEnvironment;
  readonly controlRef: RefObject<NewSkillsControlHandle | null>;
}): ReactNode {
  const { environmentId, name, personal } = environment;
  const labelId = useId();
  const valueId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const change = useNewSkillsSettingChange(environmentId);
  const { userId } = useSkillStoreViewer();
  // Counted by key so an in-flight write stays locked across pick switches.
  const changing =
    useIsMutatingOf({
      mutationKey: skillStoreMutationKeys.newSkills(userId, environmentId),
    }) > 0;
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
  useImperativeHandle(
    controlRef,
    () => ({
      open: () => {
        const trigger = triggerRef.current;
        if (!canOpen || trigger === null || trigger.disabled) return;
        trigger.scrollIntoView({ block: "nearest" });
        trigger.focus();
        setOpen(true);
      },
    }),
    [canOpen],
  );
  if (list.data === undefined || list.data === null) return null;

  const { newSkillsFrozen, reviewer } = list.data;
  const valueLabel = newSkillsFrozen ? "Frozen" : "Self-evolving";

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
  const frozenDescription = personal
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
              ref={triggerRef}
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
              value={newSkillsFrozen ? "frozen" : "self-evolving"}
              onValueChange={(value) => {
                const nextFrozen = value === "frozen";
                if (nextFrozen === newSkillsFrozen) return;
                change.mutate(nextFrozen);
              }}
            >
              <DropdownMenuRadioItem
                value="frozen"
                disabled={disabled}
                className="items-start"
              >
                <span className="flex min-w-0 flex-col">
                  <span>Frozen</span>
                  <span className="text-ui-xs text-pretty text-muted-foreground">
                    {frozenDescription}
                  </span>
                </span>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem
                value="self-evolving"
                disabled={disabled}
                className="items-start"
              >
                <span className="flex min-w-0 flex-col">
                  <span>Self-evolving</span>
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
