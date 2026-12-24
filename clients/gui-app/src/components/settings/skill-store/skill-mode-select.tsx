import type { ReactNode, RefObject } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { SkillSetting } from "@/lib/skill-store/skill-store-answers";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import {
  LOCK_TOOLTIP_MEMBER,
  type SkillSettingOption,
} from "./skill-dialog-words";

/**
 * Dropdown for a skill's setting. `disabled`, while a write is on its way, is
 * `aria-disabled` and stays shut: the trigger gets the focus back from the list
 * it closes, and a native `disabled` would drop it to the dialog behind.
 */
export function SkillModeSelect<Setting extends SkillSetting>({
  ref,
  ...props
}: {
  readonly value: Setting;
  readonly options: readonly SkillSettingOption<Setting>[];
  readonly disabled: boolean;
  readonly memberReadOnly: boolean;
  readonly pending: boolean;
  readonly ariaLabel: string;
  readonly onChange: (setting: Setting) => void;
  /** The trigger, for a question its choice opens to hand the focus back to. */
  readonly ref?: RefObject<HTMLButtonElement | null>;
}): ReactNode {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <Select
        value={props.value}
        disabled={props.memberReadOnly}
        open={props.disabled ? false : undefined}
        onValueChange={(value) => {
          // Letters typed on the shut trigger choose too.
          if (props.disabled) return;
          const picked = props.options.find(
            (option) => option.setting === value,
          );
          if (picked !== undefined && picked.setting !== props.value)
            props.onChange(picked.setting);
        }}
      >
        <TooltipWrapper
          label={props.memberReadOnly ? LOCK_TOOLTIP_MEMBER : null}
          side="bottom"
          sideOffset={undefined}
          align="end"
        >
          {/* A span keeps hover active for the tooltip while the trigger is disabled. */}
          <span className="inline-flex">
            <SelectTrigger
              ref={ref}
              size="sm"
              aria-label={props.ariaLabel}
              aria-disabled={props.disabled || undefined}
              data-testid="skill-mode-select"
            >
              <SelectValue>{skillModeLabel(props.value)}</SelectValue>
            </SelectTrigger>
          </span>
        </TooltipWrapper>
        <SelectContent align="end" className="w-[min(90vw,24rem)]">
          {props.options.map(({ setting, description, off }) => (
            <SelectItem
              key={setting}
              value={setting}
              textValue={skillModeLabel(setting)}
              disabled={off}
              data-testid={`skill-mode-option-${setting}`}
            >
              <span className="flex min-w-0 flex-col gap-0.5 py-1">
                <span className="font-medium">{skillModeLabel(setting)}</span>
                <span className="text-ui-xs whitespace-normal text-muted-foreground">
                  {description}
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
