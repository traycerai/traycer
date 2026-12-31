import type { ReactNode } from "react";
import { Layers, List } from "lucide-react";
import { HistoryFilterRow } from "@/components/epics/history-filter-list";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import type {
  HistoryKind,
  HistoryKindView,
} from "@/components/epics/use-history-kind-view";
import { Button } from "@/components/ui/button";

const KINDS: ReadonlyArray<{
  readonly value: HistoryKind;
  readonly label: string;
}> = [
  { value: "all", label: "All" },
  { value: "task", label: "Tasks" },
  { value: "factory", label: "Factories" },
];

function kindDisabled(view: HistoryKindView, value: HistoryKind): boolean {
  return view.blocked !== null && value !== "all" && value !== view.value;
}

function kindIcon(value: HistoryKind): ReactNode {
  if (value === "factory")
    return <FactoryBadge color={null} className={undefined} />;
  const Icon = value === "all" ? List : Layers;
  return <Icon className="size-4 shrink-0 text-muted-foreground" />;
}

/** The three at the top of the sidebar, one row each. */
export function HistoryKindRows(props: {
  readonly view: HistoryKindView;
}): ReactNode {
  const { view } = props;
  return (
    <div role="group" aria-label="Kind" className="flex flex-col gap-px">
      {KINDS.map(({ value, label }) => (
        <HistoryFilterRow
          key={value}
          label={label}
          detail={null}
          truncateFromStart={false}
          icon={kindIcon(value)}
          on={view.value === value}
          ticked={false}
          disabled={kindDisabled(view, value)}
          onClick={() => view.onSelect(value)}
        />
      ))}
      <HistoryKindNote view={view} />
    </div>
  );
}

/** The same three in one line, where the sidebar has no room. */
export function HistoryKindSegments(props: {
  readonly view: HistoryKindView;
}): ReactNode {
  const { view } = props;
  return (
    <div
      role="group"
      aria-label="Kind"
      className="flex shrink-0 rounded-lg bg-foreground/5 p-0.5"
    >
      {KINDS.map(({ value, label }) => (
        <Button
          key={value}
          type="button"
          variant="muted"
          size="sm"
          className="pointer-coarse:min-w-12"
          aria-pressed={view.value === value}
          disabled={kindDisabled(view, value)}
          onClick={() => view.onSelect(value)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

export function HistoryKindNote(props: {
  readonly view: HistoryKindView;
}): ReactNode {
  if (props.view.blocked === null) return null;
  return (
    <p className="px-2 py-0.5 text-ui-xs text-muted-foreground">
      {props.view.blocked}
    </p>
  );
}
