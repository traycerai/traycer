import { useId, type ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { AgentsPickerOption } from "./task-agents-view";

/** The picker's value for every bot; a group's is its key behind a prefix. */
const ALL_BOTS_VALUE = "all";
const GROUP_VALUE_PREFIX = "bot:";

function optionValue(key: string | null): string {
  return key === null ? ALL_BOTS_VALUE : `${GROUP_VALUE_PREFIX}${key}`;
}

function optionKey(value: string): string | null {
  return value.startsWith(GROUP_VALUE_PREFIX)
    ? value.slice(GROUP_VALUE_PREFIX.length)
    : null;
}

/**
 * The Agents tab's filter row: a menu of every bot ("All bots" first, then
 * each group with its count) and a "Working" switch. One line tall however
 * many bots the task has; on touch both controls are finger-sized.
 */
export function AgentsFilterBar(props: {
  readonly options: ReadonlyArray<AgentsPickerOption>;
  /** The picked group's key, `null` for every bot. */
  readonly bot: string | null;
  readonly working: boolean;
  readonly onPickBot: (bot: string | null) => void;
  readonly onWorkingChange: (working: boolean) => void;
  /** The id of the list the controls narrow. */
  readonly controls: string;
}): ReactNode {
  const switchId = useId();
  return (
    <div
      className="flex min-w-0 items-center gap-2 px-2 pt-1"
      data-testid="task-panel-agents-filter"
    >
      <Select
        value={optionValue(props.bot)}
        onValueChange={(value) => {
          props.onPickBot(optionKey(value));
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label="Bot"
          aria-controls={props.controls}
          className="min-w-0 flex-1 pointer-coarse:min-h-11"
          data-testid="task-panel-agents-bot-picker"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.options.map((option) => (
            <SelectItem
              key={optionValue(option.key)}
              value={optionValue(option.key)}
              data-testid="task-panel-agents-bot-option"
            >
              <span className="min-w-0 truncate">{option.label}</span>
              <span className="text-muted-foreground tabular-nums">
                · {String(option.count)}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <label
        htmlFor={switchId}
        className="flex shrink-0 cursor-pointer items-center gap-1.5 text-ui-xs text-muted-foreground pointer-coarse:min-h-11"
      >
        <Switch
          id={switchId}
          checked={props.working}
          aria-controls={props.controls}
          data-testid="task-panel-agents-working"
          onCheckedChange={props.onWorkingChange}
        />
        Working
      </label>
    </div>
  );
}
