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
import type {
  SkillMode,
  SkillSource,
} from "@/lib/skill-store/skill-store-answers";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import { LOCK_TOOLTIP_MEMBER, skillModeOptions } from "./skill-dialog-words";

/**
 * Dropdown for a skill's change setting: two choices (`Self-evolving`,
 * `Frozen`) on ordinary, derived, or commit/tag-pinned skills, and three
 * choices (`Follows <source>`, `Self-evolving`, `Frozen`) on built-ins and
 * branch-imported skills.
 */
export function SkillModeSelect(props: {
  readonly value: SkillMode;
  readonly source: SkillSource | null;
  readonly personal: boolean;
  readonly disabled: boolean;
  readonly memberReadOnly: boolean;
  readonly pending: boolean;
  readonly ariaLabel: string;
  readonly onChange: (mode: SkillMode) => void;
}): ReactNode {
  const options = skillModeOptions(props.source, props.personal);
  const effectiveValue: SkillMode =
    props.value === "follows" && props.source === null ? "frozen" : props.value;
  const triggerDisabled = props.memberReadOnly || props.disabled;
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <Select
        value={effectiveValue}
        disabled={triggerDisabled}
        onValueChange={(value) => {
          const picked = options.find((option) => option.mode === value);
          if (picked !== undefined && picked.mode !== effectiveValue)
            props.onChange(picked.mode);
        }}
      >
        <TooltipWrapper
          label={props.memberReadOnly ? LOCK_TOOLTIP_MEMBER : null}
          side="bottom"
          sideOffset={undefined}
          align="end"
        >
          {/* A span keeps hover and keyboard focus active for the tooltip while the trigger is disabled. */}
          <span
            className="inline-flex"
            tabIndex={props.memberReadOnly ? 0 : undefined}
          >
            <SelectTrigger
              size="sm"
              aria-label={props.ariaLabel}
              data-testid="skill-mode-select"
            >
              <SelectValue>
                {skillModeLabel(effectiveValue, props.source)}
              </SelectValue>
            </SelectTrigger>
          </span>
        </TooltipWrapper>
        <SelectContent align="end" className="w-[min(90vw,24rem)]">
          {options.map((option) => (
            <SelectItem
              key={option.mode}
              value={option.mode}
              textValue={option.label}
              data-testid={`skill-mode-option-${option.mode}`}
            >
              <span className="flex min-w-0 flex-col gap-0.5 py-1">
                <span className="font-medium">{option.label}</span>
                <span className="text-ui-xs whitespace-normal text-muted-foreground">
                  {option.description}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {props.pending ? <MutedAgentSpinner /> : null}
    </span>
  );
}
