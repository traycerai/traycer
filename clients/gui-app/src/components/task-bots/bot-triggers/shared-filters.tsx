import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { triggerParameterLabel } from "@/hooks/bot-triggers/bot-trigger-model";
import type {
  SharedFilterGroup,
  SharedTriggerFilters,
  TriggerChoice,
} from "@/hooks/bot-triggers/trigger-form-services";
import type { PagerDutyPriorities } from "@/hooks/bot-triggers/use-pagerduty-priorities";
import type { SharedFiltersForm } from "@/hooks/bot-triggers/use-shared-filters";
import { cn } from "@/lib/utils";

/** The filters all of a trigger's events have in common, under the events. */
export function SharedFilters(props: {
  readonly shared: SharedTriggerFilters;
  readonly form: SharedFiltersForm;
  readonly priorities: PagerDutyPriorities;
  /** Said when the trigger's events were stored with different filters. */
  readonly evened: string | null;
  /** What is wrong with the chosen places; null while nothing is known to be. */
  readonly fault: string | null;
  readonly disabled: boolean;
}) {
  const { shared, form } = props;
  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
      {shared.groups.map((group) => (
        <SharedGroup
          key={group.parameter}
          group={group}
          named={props.priorities}
          kept={form.values[group.parameter]}
          disabled={props.disabled}
          onKept={(kept) => form.setGroup(group.parameter, kept)}
        />
      ))}
      {props.evened === null ? null : (
        <p className="text-ui-sm text-muted-foreground">{props.evened}</p>
      )}
      {props.fault === null ? null : (
        <FailedLine text={props.fault} className={undefined} />
      )}
    </div>
  );
}

function SharedGroup(props: {
  readonly group: SharedFilterGroup;
  /** The choices of a group only the service can name. */
  readonly named: PagerDutyPriorities;
  /** Null while the filter leaves nothing out. */
  readonly kept: readonly string[] | null;
  readonly disabled: boolean;
  readonly onKept: (kept: readonly string[] | null) => void;
}) {
  const { group, kept, named } = props;
  const phone = useBotEditorSheet();
  const items = group.items ?? named.items;
  if (items === null && (kept === null || named.loading)) return null;
  const label = triggerParameterLabel(group.parameter);
  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-h-7 flex-wrap items-center gap-x-4 gap-y-1 pointer-coarse:min-h-11"
    >
      <span
        className={cn(
          "text-ui-sm text-muted-foreground",
          // A list of any length stands under its name on a phone.
          phone && group.items === null && items !== null && "basis-full",
        )}
      >
        {label}
      </span>
      {group.items === null && items === null ? (
        <>
          <span className="text-ui-sm text-foreground">{group.on}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="pointer-coarse:min-h-11"
            disabled={props.disabled}
            onClick={() => props.onKept(null)}
          >
            Clear
          </Button>
        </>
      ) : (
        <TickBoxes
          label={label}
          items={items ?? []}
          kept={kept}
          disabled={props.disabled}
          onKept={props.onKept}
        />
      )}
    </div>
  );
}

/** All ticked while nothing is left out. The last tick stays. */
function TickBoxes(props: {
  readonly label: string;
  readonly items: readonly TriggerChoice[];
  readonly kept: readonly string[] | null;
  readonly disabled: boolean;
  readonly onKept: (kept: readonly string[] | null) => void;
}) {
  const { items, kept } = props;
  // A stored value nobody can name stays, so that no edit drops it.
  const choices = [
    ...items,
    ...(kept ?? [])
      .filter((value) => !items.some((item) => item.value === value))
      .map((value) => ({ value, label: `${props.label} ${value}` })),
  ];
  const ticked = (value: string): boolean =>
    kept === null || kept.includes(value);
  const toggle = (value: string): void => {
    const next = choices
      .map((choice) => choice.value)
      .filter((item) => (item === value ? !ticked(item) : ticked(item)));
    if (next.length > 0)
      props.onKept(next.length === choices.length ? null : next);
  };
  return choices.map(({ value, label }) => (
    <label
      key={value}
      className="flex items-center gap-2 self-stretch text-ui-sm text-foreground pointer-coarse:min-h-11"
    >
      <Checkbox
        checked={ticked(value)}
        disabled={props.disabled}
        onCheckedChange={() => toggle(value)}
      />
      {label}
    </label>
  ));
}
