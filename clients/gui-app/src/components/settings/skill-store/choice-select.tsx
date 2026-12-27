import type { ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { PickedLabel } from "./picked-label";
import { unavailableAria } from "./unavailable-aria";

/** One thing a {@link ChoiceSelect} offers. */
export interface Choice<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** The label as running text has it. */
  readonly inText: string;
  /** What picking it means, or why it is off; null where the label says it all. */
  readonly description: string | null;
  readonly off: boolean;
}

/** What holds a picker that is a `word` of running text: on the line of the words around it. */
export const WORD_BOX = "-mx-1 align-baseline";

/** A picker for one of a few choices, each with what it means: a `word` of running text, or a `field` of a form. */
export function ChoiceSelect<Value extends string>(props: {
  readonly value: Value;
  readonly choices: readonly Choice<Value>[];
  /** Its name for a screen reader, which makes sense without the words around it. */
  readonly label: string;
  readonly look: "word" | "field";
  /** Why this person may not pick; null for one who may. */
  readonly locked: string | null;
  readonly disabled: boolean;
  readonly onPick: (value: Value) => void;
}): ReactNode {
  const { value, choices, look, locked } = props;
  const picked = choices.find((choice) => choice.value === value);
  return (
    <Select
      value={value}
      disabled={props.disabled}
      open={locked === null ? undefined : false}
      onValueChange={(next) => {
        // Letters typed on the shut trigger pick too.
        if (locked !== null) return;
        const pressed = choices.find((choice) => choice.value === next);
        if (pressed !== undefined) props.onPick(pressed.value);
      }}
    >
      <TooltipWrapper
        label={locked}
        side="bottom"
        sideOffset={undefined}
        align="start"
      >
        <span
          className={cn(
            "inline-flex max-w-full min-w-0",
            look === "field" ? "w-full" : WORD_BOX,
          )}
        >
          <SelectTrigger
            size="sm"
            variant={look}
            aria-label={props.label}
            {...unavailableAria(locked)}
          >
            <SelectValue>
              {look === "word" ? (
                <span className="truncate">{picked?.inText}</span>
              ) : (
                // Two lines hold the longest of them.
                <span className="line-clamp-2 text-left leading-tight whitespace-normal">
                  <PickedLabel label={picked?.label ?? ""} look="quiet" />
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
        </span>
      </TooltipWrapper>
      <SelectContent align="start" className="w-[min(90vw,24rem)]">
        {choices.map(({ value: offered, label, description, off }) => (
          <SelectItem
            key={offered}
            value={offered}
            textValue={label}
            disabled={off}
            retainEnabledAppearance
          >
            <span className="flex min-w-0 flex-col gap-0.5 py-1">
              {/* Off dims the name only: the line under it says why, and has to be read. */}
              <span
                className={cn("font-medium wrap-anywhere", off && "opacity-50")}
              >
                {label}
              </span>
              {description === null ? null : (
                <span className="text-ui-xs whitespace-normal text-muted-foreground">
                  {description}
                </span>
              )}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
