import { useId, type ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import type { ChatTreeBotOption } from "./chat-tree-bot-scope";

/** The picker's value for every bot; a bot's is its id behind a prefix. */
const ALL_BOTS_VALUE = "all";
const BOT_VALUE_PREFIX = "bot:";

function optionValue(key: string | null): string {
  return key === null ? ALL_BOTS_VALUE : `${BOT_VALUE_PREFIX}${key}`;
}

function optionKey(value: string): string | null {
  return value.startsWith(BOT_VALUE_PREFIX)
    ? value.slice(BOT_VALUE_PREFIX.length)
    : null;
}

/**
 * The Workers tree's filter row, above its rows: which bot's workers it shows
 * ("All bots" first, then each bot with its mascot and worker count) and a
 * "Working" switch. A task with one bot gets the switch alone (`options`
 * null). One line tall; on touch both controls are finger-sized.
 */
export function ChatTreeFilterBar(props: {
  readonly options: ReadonlyArray<ChatTreeBotOption> | null;
  /** The bot shown, `null` for every bot. */
  readonly bot: string | null;
  readonly working: boolean;
  readonly onPickBot: (bot: string | null) => void;
  readonly onWorkingChange: (working: boolean) => void;
}): ReactNode {
  const switchId = useId();
  return (
    <div
      className="flex min-w-0 items-center justify-end gap-2 px-2 pb-1"
      data-testid="chat-tree-filter-bar"
    >
      {props.options === null ? null : (
        <Select
          value={optionValue(props.bot)}
          onValueChange={(value) => {
            props.onPickBot(optionKey(value));
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label="Bot"
            className="min-w-0 flex-1 pointer-coarse:min-h-11"
            data-testid="chat-tree-bot-picker"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {props.options.map((option) => (
              <SelectItem
                key={optionValue(option.key)}
                value={optionValue(option.key)}
                data-testid="chat-tree-bot-option"
              >
                {option.mascot === null ? null : (
                  <BotMascot
                    chatId={option.mascot.chatId}
                    appearance={option.mascot.appearance}
                    size="xs"
                  />
                )}
                <span className="min-w-0 truncate">{option.label}</span>
                <span className="text-muted-foreground tabular-nums">
                  · {String(option.count)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <label
        htmlFor={switchId}
        className="flex shrink-0 cursor-pointer items-center gap-1.5 text-ui-xs text-muted-foreground pointer-coarse:min-h-11"
      >
        <Switch
          id={switchId}
          checked={props.working}
          data-testid="chat-tree-working"
          onCheckedChange={props.onWorkingChange}
        />
        Working
      </label>
    </div>
  );
}
