import type { ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { SkillMode } from "@/lib/skill-store/skill-store-answers";
import {
  LOCK_TOOLTIP_MEMBER,
  skillModeDescription,
  skillModeLabel,
} from "./skill-dialog-words";

const THREE_MODES: readonly SkillMode[] = [
  "follows",
  "self_evolving",
  "frozen",
];
const TWO_MODES: readonly SkillMode[] = ["self_evolving", "frozen"];

/**
 * Dropdown for a skill's change setting: two choices (`Self-evolving`,
 * `Frozen`) on ordinary or commit/tag-pinned skills, and three choices
 * (`Follows <source>`, `Self-evolving`, `Frozen`) on built-ins and
 * branch-imported skills.
 */
export function SkillModeSelect(props: {
  readonly value: SkillMode;
  readonly sourceLabel: string | null;
  readonly personal: boolean;
  readonly disabled: boolean;
  readonly memberReadOnly: boolean;
  readonly pending: boolean;
  readonly ariaLabel: string;
  readonly onChange: (mode: SkillMode) => void;
}): ReactNode {
  const options = props.sourceLabel === null ? TWO_MODES : THREE_MODES;
  const effectiveValue: SkillMode =
    props.value === "follows" && props.sourceLabel === null
      ? "frozen"
      : props.value;
  const currentLabel = skillModeLabel(effectiveValue, props.sourceLabel);
  const trigger = (
    <SelectTrigger
      aria-label={props.ariaLabel}
      size="sm"
      className="max-w-full min-w-36"
    >
      <SelectValue>{currentLabel}</SelectValue>
    </SelectTrigger>
  );
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <Select
        value={effectiveValue}
        disabled={props.disabled || props.memberReadOnly}
        onValueChange={(next) => {
          if (
            next === "follows" ||
            next === "self_evolving" ||
            next === "frozen"
          ) {
            if (next !== effectiveValue) props.onChange(next);
          }
        }}
      >
        {props.memberReadOnly ? (
          <TooltipWrapper
            label={LOCK_TOOLTIP_MEMBER}
            side="bottom"
            sideOffset={undefined}
            align="center"
          >
            <span className="inline-flex">{trigger}</span>
          </TooltipWrapper>
        ) : (
          trigger
        )}
        <SelectContent align="end" className="max-w-80">
          {options.map((mode) => (
            <SelectItem key={mode} value={mode} className="items-start">
              <div className="flex flex-col gap-0.5 py-0.5 text-left">
                <span className="font-medium">
                  {skillModeLabel(mode, props.sourceLabel)}
                </span>
                <span className="text-ui-xs whitespace-normal text-muted-foreground">
                  {skillModeDescription(
                    mode,
                    props.sourceLabel,
                    props.personal,
                  )}
                </span>
              </div>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {props.pending ? <MutedAgentSpinner /> : null}
    </span>
  );
}
