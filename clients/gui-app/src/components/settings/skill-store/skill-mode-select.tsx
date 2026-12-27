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
import { PausedMark } from "./paused-mark";
import { PickedLabel } from "./picked-label";
import {
  LOCK_TOOLTIP_MEMBER,
  type SkillSettingOption,
} from "./skill-dialog-words";

/**
 * The way on beside an option that is off until something is decided. It is an
 * entry of the list, not a button in it: the arrows reach nothing else there.
 */
const REVIEW = "review";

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
  /** Why agents do nothing of what the setting lets them, for now; null while they may, or where it lets them nothing. */
  readonly paused: string | null;
  /** `quiet` in a table's row: a box only while it is pointed at. */
  readonly look: "boxed" | "quiet";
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
          onReview: null,
        },
    ) ?? props.options;
  const review = options
    .map(({ onReview }) => onReview)
    .find((opens) => opens !== null);
  // An option that turns off can no longer hold the focus, nor "Review" once
  // it goes, so the browser has dropped it by the time this runs, and the
  // arrows with it. The value that is set takes it over, where an Enter
  // already on its way changes nothing, or the list itself while that one is
  // off too.
  const list = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const offNow = options.map(({ off }) => off).join();
  useLayoutEffect(() => {
    const focused = lastFocused.current;
    if (
      focused === null ||
      (focused.isConnected && !focused.hasAttribute("data-disabled"))
    )
      return;
    const set = list.current?.querySelector<HTMLElement>(
      '[role="option"][data-state="checked"]:not([data-disabled])',
    );
    (set ?? list.current)?.focus();
  }, [offNow]);
  const { paused } = props;
  const lock = props.memberReadOnly ? LOCK_TOOLTIP_MEMBER : null;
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
          if (value === REVIEW) {
            // Not by an "r" typed on the shut trigger, which shows no "Review".
            if (openedWith !== null) review?.();
            return;
          }
          const picked = options.find((option) => option.setting === value);
          if (picked !== undefined && picked.setting !== props.value)
            props.onChange(picked.setting);
        }}
      >
        <TooltipWrapper
          label={
            paused === null || lock === null
              ? (paused ?? lock)
              : `${paused} ${lock}`
          }
          side="bottom"
          sideOffset={undefined}
          align="end"
        >
          {/* A span keeps hover active for the tooltip while the trigger is disabled. */}
          <span className="relative inline-flex min-w-0">
            {paused === null ? null : <PausedMark hangs />}
            <SelectTrigger
              ref={ref}
              size="sm"
              variant={props.look === "quiet" ? "quiet" : "outline"}
              aria-label={props.ariaLabel}
              aria-description={paused ?? undefined}
              aria-disabled={props.disabled || undefined}
              data-testid="skill-mode-select"
            >
              <SelectValue>
                <span
                  className={cn(
                    "flex min-w-0",
                    paused !== null && "text-muted-foreground",
                  )}
                >
                  <PickedLabel
                    label={skillModeLabel(props.value)}
                    look={props.look}
                  />
                </span>
              </SelectValue>
            </SelectTrigger>
          </span>
        </TooltipWrapper>
        <SelectContent
          ref={list}
          align="end"
          className="w-[min(90vw,24rem)]"
          onFocus={(event) => {
            lastFocused.current = event.target;
          }}
        >
          {options.map(({ setting, description, off, onReview }) => (
            <div key={setting} className="flex items-end">
              <SelectItem
                value={setting}
                textValue={skillModeLabel(setting)}
                disabled={off}
                retainEnabledAppearance
                roomForCheck={onReview === null}
                className={cn(onReview !== null && "w-auto")}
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
              {onReview === null ? null : (
                <SelectItem
                  value={REVIEW}
                  roomForCheck={false}
                  // At the bottom, on the sentence's line, also where touch makes it taller.
                  className="w-auto shrink-0 items-end"
                >
                  <span className="py-1 text-ui-xs font-medium underline underline-offset-4">
                    Review
                  </span>
                </SelectItem>
              )}
            </div>
          ))}
        </SelectContent>
      </Select>
      {props.pending ? <MutedAgentSpinner /> : null}
    </span>
  );
}
