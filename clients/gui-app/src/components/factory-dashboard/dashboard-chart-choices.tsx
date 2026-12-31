import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  usageGroupChoices,
  usageMetricChoices,
  type UsageChartView,
} from "@/lib/factory-dashboard/dashboard-usage-choices";

interface DashboardChartChoicesProps {
  readonly widget: DashboardWidgetOf<"usage">;
  readonly view: UsageChartView;
  readonly weekly: boolean;
  readonly onChange: (view: UsageChartView) => void;
}

/** The daily chart's heading, whose words choose what its bars show. */
export function DashboardChartHeading(
  props: DashboardChartChoicesProps,
): ReactNode {
  return (
    <h3 className="min-w-0 pt-0.5 text-ui-sm font-medium text-foreground">
      <MetricChoice {...props} /> {props.weekly ? "per week" : "per day"}{" "}
      <GroupChoice {...props} />
    </h3>
  );
}

/** The same choices beside a title an agent wrote, which stays as written. */
export function DashboardChartChoices(
  props: DashboardChartChoicesProps,
): ReactNode {
  return (
    <span className="shrink-0 pt-0.5 text-ui-sm whitespace-nowrap">
      <MetricChoice {...props} /> <GroupChoice {...props} />
    </span>
  );
}

function MetricChoice(props: DashboardChartChoicesProps): ReactNode {
  const { view, widget } = props;
  return (
    <WordMenu
      label="Figure"
      value={view.metric}
      options={usageMetricChoices(widget)}
      onChange={(metric) => props.onChange({ ...view, metric })}
      testId="dashboard-chart-metric"
    />
  );
}

function GroupChoice(props: DashboardChartChoicesProps): ReactNode {
  const { view, widget } = props;
  return (
    <>
      {view.groupBy === null ? null : "by "}
      <WordMenu
        label="Split by"
        value={view.groupBy}
        options={usageGroupChoices(widget)}
        onChange={(groupBy) => props.onChange({ ...view, groupBy })}
        testId="dashboard-chart-group"
      />
    </>
  );
}

function WordMenu<Value extends string | null>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<{
    readonly value: Value;
    readonly label: string;
  }>;
  readonly onChange: (value: Value) => void;
  readonly testId: string;
}): ReactNode {
  const chosen = props.options.find((option) => option.value === props.value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="title-word"
          size="inline"
          data-testid={props.testId}
        >
          {chosen?.label}
          <ChevronDown
            aria-hidden
            className="size-3.5"
            data-usage-export-exclude=""
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label={props.label}>
        <DropdownMenuRadioGroup
          value={String(props.value)}
          onValueChange={(next) => {
            const option = props.options.find(
              (entry) => String(entry.value) === next,
            );
            if (option !== undefined) props.onChange(option.value);
          }}
        >
          {props.options.map((option) => (
            <DropdownMenuRadioItem
              key={String(option.value)}
              value={String(option.value)}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
