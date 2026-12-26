import { useMemo, type ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  distinctHostCaptions,
  type HostChoice,
  type HostTypeFilter,
} from "./host-choice-model";
import { HOST_SWITCHER_LIST_ATTRIBUTE } from "./host-switcher-portal";
import { HostTypeChips } from "./host-type-chips";

const TYPE_LABELS = {
  all: "All",
  computers: "Computers",
  sandboxes: "Sandboxes",
  offline: "Offline",
  "agent-sandboxes": "Agent sandboxes",
} as const;

const ALL_OWNERS = "All owners";

function ownerOptions(choices: readonly HostChoice[]) {
  const owners = new Map(choices.map((row) => [row.ownerKey, row.ownerLabel]));
  const sorted = [...owners].sort(
    ([aKey, a], [bKey, b]) => a.localeCompare(b) || aKey.localeCompare(bKey),
  );
  const captions = new Map(sorted);
  for (const [label, group] of Map.groupBy(sorted, ([, text]) => text)) {
    if (group.length === 1) continue;
    for (const [index, [key]] of group.entries()) {
      const uniqueHost = choices.find(
        (row) =>
          row.ownerKey === key &&
          !choices.some(
            (other) =>
              other.ownerKey !== key &&
              other.ownerLabel === label &&
              other.name === row.name,
          ),
      );
      captions.set(
        key,
        uniqueHost
          ? `${label} · ${uniqueHost.name}`
          : `${label} (${index + 1})`,
      );
    }
  }
  return [...distinctHostCaptions(captions, [ALL_OWNERS])];
}

export function HostChoiceFilters(props: {
  readonly choices: readonly HostChoice[];
  readonly filter: HostTypeFilter;
  readonly ownerKey: string | null;
  readonly onFilter: (type: HostTypeFilter) => void;
  readonly onOwner: (key: string | null) => void;
}): ReactNode {
  const options = useMemo(() => ownerOptions(props.choices), [props.choices]);
  const types: HostTypeFilter[] = ["all", "computers", "sandboxes", "offline"];
  if (
    props.filter === "agent-sandboxes" ||
    props.choices.some((row) => row.kind === "agent-sandbox")
  ) {
    types.push("agent-sandboxes");
  }
  const showOwners = options.length > 1 || props.ownerKey !== null;
  return (
    // The owner filter shares the chips' line while both fit, and takes the
    // next line when they do not.
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 py-1">
      <HostTypeChips
        types={types}
        labels={TYPE_LABELS}
        value={props.filter}
        onChange={props.onFilter}
      />
      {showOwners ? (
        <div className="ms-auto flex min-w-0">
          <Select
            value={props.ownerKey === null ? "all" : `owner:${props.ownerKey}`}
            onValueChange={(value) =>
              props.onOwner(value === "all" ? null : value.slice(6))
            }
          >
            <SelectTrigger
              size="xs"
              aria-label="Filter by owner"
              className="max-w-full"
            >
              <SelectValue placeholder="Choose owner" />
            </SelectTrigger>
            <SelectContent {...{ [HOST_SWITCHER_LIST_ATTRIBUTE]: "true" }}>
              <SelectItem value="all">{ALL_OWNERS}</SelectItem>
              {options.map(([key, text]) => (
                <SelectItem key={key} value={`owner:${key}`}>
                  {text}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </div>
  );
}
