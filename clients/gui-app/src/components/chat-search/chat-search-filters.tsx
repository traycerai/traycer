import type { ReactNode } from "react";
import type { ChatSearchRoleFilter } from "@traycer/protocol/host/chat-search/schemas";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ChatSearchDatePreset } from "@/stores/chat-search/chat-search-store";

interface FilterOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
}

const OWN_ROLE_OPTIONS: ReadonlyArray<FilterOption<ChatSearchRoleFilter>> = [
  { value: "any", label: "All messages" },
  // Only the prompts this user typed. Notices, cards and prompts sent by other
  // agents match under "All messages" alone.
  { value: "human", label: "Your messages" },
];

/**
 * What agents wrote in their own chats, which for a bot is not what it sent
 * the person: that is the `reply` tier, and no one request asks for a worker's
 * words and a bot's sent messages without the bot's other prose. So it goes by
 * the name its rows have, never "Replies".
 */
const AGENT_REPLY_OPTION: FilterOption<ChatSearchRoleFilter> = {
  value: "assistant",
  label: "Agent reply",
};
const ALL_ROLE_OPTIONS = [...OWN_ROLE_OPTIONS, AGENT_REPLY_OPTION];

const DATE_OPTIONS: ReadonlyArray<FilterOption<ChatSearchDatePreset>> = [
  { value: "any", label: "Any time" },
  { value: "day", label: "Past day" },
  { value: "week", label: "Past week" },
  { value: "month", label: "Past month" },
  { value: "year", label: "Past year" },
];

/** Whose words and from when, for every surface that searches messages. */
export function ChatSearchFilters(props: {
  readonly roleFilter: ChatSearchRoleFilter;
  readonly datePreset: ChatSearchDatePreset;
  /** Offers the search of agents' own words, told apart from what bots sent. */
  readonly agentReplies: boolean;
  readonly disabled: boolean;
  readonly onRoleFilterChange: (roleFilter: ChatSearchRoleFilter) => void;
  readonly onDatePresetChange: (datePreset: ChatSearchDatePreset) => void;
}): ReactNode {
  return (
    <>
      <FilterSelect
        label="Message filter"
        options={props.agentReplies ? ALL_ROLE_OPTIONS : OWN_ROLE_OPTIONS}
        value={props.roleFilter}
        disabled={props.disabled}
        onChange={props.onRoleFilterChange}
      />
      <FilterSelect
        label="Date"
        options={DATE_OPTIONS}
        value={props.datePreset}
        disabled={props.disabled}
        onChange={props.onDatePresetChange}
      />
    </>
  );
}

function FilterSelect<Value extends string>(props: {
  readonly label: string;
  readonly options: ReadonlyArray<FilterOption<Value>>;
  readonly value: Value;
  readonly disabled: boolean;
  readonly onChange: (value: Value) => void;
}): ReactNode {
  const { options, onChange } = props;
  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        const option = options.find((entry) => entry.value === value);
        if (option !== undefined) onChange(option.value);
      }}
    >
      <SelectTrigger size="sm" aria-label={props.label} className="w-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
