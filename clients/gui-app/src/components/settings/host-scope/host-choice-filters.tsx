import { useMemo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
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
  readonly countLabel: string;
}): ReactNode {
  const options = useMemo(() => ownerOptions(props.choices), [props.choices]);
  const types: HostTypeFilter[] = ["all", "computers", "sandboxes", "offline"];
  if (
    props.filter === "agent-sandboxes" ||
    props.choices.some((row) => row.kind === "agent-sandbox")
  ) {
    types.push("agent-sandboxes");
  }
  return (
    <div className="shrink-0 space-y-1 px-2 py-1">
      <div
        role="group"
        aria-label="Filter by type"
        className="flex flex-wrap gap-0.5"
      >
        {types.map((type) => (
          <Button
            key={type}
            type="button"
            size="xs"
            variant="ghost"
            aria-pressed={props.filter === type}
            onClick={() => props.onFilter(type)}
          >
            {TYPE_LABELS[type]}
          </Button>
        ))}
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-ui-xs text-muted-foreground">
        <span role="status">{props.countLabel}</span>
        {options.length > 1 || props.ownerKey !== null ? (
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
        ) : null}
      </div>
    </div>
  );
}
