import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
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
  // An open list keeps the values it opened with, so that none moves under the
  // pointer when a read that adds one is answered. What it says of each, and
  // whether it is off, stays the newest; one no longer offered is off.
  const [openedWith, setOpenedWith] = useState<typeof props.options | null>(
    null,
  );
  const options =
    openedWith?.map(
      (opened) =>
        props.options.find(({ setting }) => setting === opened.setting) ?? {
          ...opened,
          off: true,
        },
    ) ?? props.options;
  // An option that turns off can no longer hold the focus, so the browser has
  // dropped it by the time this runs, and the arrows with it. The value that
  // is set takes it over, where an Enter already on its way changes nothing,
  // or the list itself while that one is off too.
  const lastFocused = useRef<HTMLElement | null>(null);
  const offNow = options.map(({ off }) => off).join();
  useLayoutEffect(() => {
    if (lastFocused.current?.hasAttribute("data-disabled") !== true) return;
    const list = lastFocused.current.closest<HTMLElement>('[role="listbox"]');
    const set = list?.querySelector<HTMLElement>(
      '[role="option"][data-state="checked"]:not([data-disabled])',
    );
    (set ?? list)?.focus();
  }, [offNow]);
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <Select
        value={props.value}
        disabled={props.memberReadOnly}
        open={props.disabled ? false : undefined}
        onOpenChange={(open) => setOpenedWith(open ? props.options : null)}
        onValueChange={(value) => {
          // Letters typed on the shut trigger choose too.
          if (props.disabled) return;
          const picked = options.find((option) => option.setting === value);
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
        <SelectContent
          align="end"
          className="w-[min(90vw,24rem)]"
          onFocus={(event) => {
            lastFocused.current = event.target;
          }}
        >
          {options.map(({ setting, description, off }) => (
            <SelectItem
              key={setting}
              value={setting}
              textValue={skillModeLabel(setting)}
              disabled={off}
              retainEnabledAppearance
              data-testid={`skill-mode-option-${setting}`}
            >
              <span className="flex min-w-0 flex-col gap-0.5 py-1">
                {/* Off dims the name only: the line under it says why, and has to be read. */}
                <span className={cn("font-medium", off && "opacity-50")}>
                  {skillModeLabel(setting)}
                </span>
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
