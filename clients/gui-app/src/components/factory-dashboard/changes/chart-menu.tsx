import { use, useRef, type ReactNode, type RefObject } from "react";
import { Ellipsis } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ChartChangesContext,
  type ChartLastChange,
  type ChartMenuActions,
} from "@/components/factory-dashboard/changes/chart-changes-context";
import { ConfirmMenuItem } from "@/components/factory-dashboard/changes/confirm-menu-item";
import { useTaskAgentName } from "@/hooks/factory-dashboard/use-task-agent-name";
import type { ChartSpan } from "@/lib/factory-dashboard/dashboard-chart-edits";
import { changeDay } from "@/lib/factory-dashboard/dashboard-words";

const SPANS: ReadonlyArray<{
  readonly span: ChartSpan;
  readonly label: string;
}> = [
  { span: 1, label: "Quarter width" },
  { span: 2, label: "Half width" },
  { span: 4, label: "Full width" },
];

/** The end of a chart's title row: its preview mark, and its menu. */
export function ChartControls(props: {
  readonly widgetId: string;
  readonly title: string;
  readonly asTable: boolean;
  /** `null` for a list, which is no chart. */
  readonly onAsTableChange: ((asTable: boolean) => void) | null;
}): ReactNode {
  const changes = use(ChartChangesContext);
  if (changes === null) return null;
  const actions = changes.actionsFor(props.widgetId);
  const mark = changes.marks.get(props.widgetId);
  return (
    <>
      {actions === null ? null : (
        <ChartMenu {...props} actions={actions} formField={changes.formField} />
      )}
      {mark === undefined ? null : (
        <Badge
          variant="raised"
          className="rounded-full"
          data-testid="dashboard-chart-mark"
        >
          Preview: {mark}
        </Badge>
      )}
    </>
  );
}

function ChartMenu(props: {
  readonly widgetId: string;
  readonly title: string;
  readonly asTable: boolean;
  readonly onAsTableChange: ((asTable: boolean) => void) | null;
  readonly actions: ChartMenuActions;
  readonly formField: RefObject<HTMLElement | null>;
}): ReactNode {
  const { actions, asTable, formField, onAsTableChange } = props;
  const asked = useRef(false);
  const { lastChange, onChange, onHide, widget } = actions;
  const viewAsTable = drawsBars(widget) ? onAsTableChange : null;
  const arranges =
    actions.onResize !== null ||
    actions.onMoveEarlier !== null ||
    actions.onMoveLater !== null;
  if (
    onChange === null &&
    onHide === null &&
    viewAsTable === null &&
    lastChange === null
  )
    return null;
  return (
    <DropdownMenu
      onOpenChange={(opens) => {
        if (opens) asked.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          // Its dots line up with the card's edge, and leave the title room.
          className="last:-mr-1"
          aria-label={`Menu of ${props.title}`}
          data-testid={`dashboard-chart-menu-${props.widgetId}`}
          data-usage-export-exclude=""
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto min-w-52"
        onCloseAutoFocus={(event) => {
          // The closing menu takes back the focus the form took as it opened.
          if (!asked.current || formField.current === null) return;
          event.preventDefault();
          formField.current.focus();
        }}
      >
        {onChange === null ? null : (
          <DropdownMenuItem
            onSelect={() => {
              asked.current = true;
              onChange();
            }}
          >
            Change this chart
          </DropdownMenuItem>
        )}
        <PinAndHide actions={actions} />
        {viewAsTable === null ? null : (
          <DropdownMenuItem onSelect={() => viewAsTable(!asTable)}>
            {asTable ? "View as chart" : "View as table"}
          </DropdownMenuItem>
        )}
        {arranges ? <ArrangeChart actions={actions} /> : null}
        {lastChange === null ? null : (
          <>
            <DropdownMenuSeparator />
            <p className="px-1.5 py-1 text-ui-xs text-muted-foreground">
              <LastChange change={lastChange} />
            </p>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PinAndHide(props: { readonly actions: ChartMenuActions }): ReactNode {
  const { onHide, onPin, saving } = props.actions;
  return (
    <>
      {onPin === null ? null : (
        <DropdownMenuItem
          disabled={onPin.pinned || saving}
          onSelect={onPin.pin}
        >
          {onPin.pinned ? "Pinned to Overview" : "Pin to Overview"}
        </DropdownMenuItem>
      )}
      {onHide === null ? null : (
        <ConfirmMenuItem
          label="Hide"
          confirmLabel="Click again to hide"
          testId="dashboard-hide-chart"
          onConfirm={saving ? null : onHide}
        />
      )}
    </>
  );
}

function drawsBars(widget: ChartMenuActions["widget"]): boolean {
  return widget.visualization === "timeseries" || widget.source === "summary";
}

function LastChange(props: { readonly change: ChartLastChange }): ReactNode {
  const { agentId, at, copied, did } = props.change;
  const name = useTaskAgentName(agentId) ?? "an agent";
  return `${did} ${copied ? "with a copied layout" : `by ${name}`}, ${changeDay(at)}`;
}

function ArrangeChart(props: {
  readonly actions: ChartMenuActions;
}): ReactNode {
  const { onMoveEarlier, onMoveLater, onResize, saving, widget } =
    props.actions;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Move or resize</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem
          disabled={onMoveEarlier === null || saving}
          onSelect={() => onMoveEarlier?.()}
        >
          Move earlier
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={onMoveLater === null || saving}
          onSelect={() => onMoveLater?.()}
        >
          Move later
        </DropdownMenuItem>
        {onResize === null ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              value={String(widget.layout.span)}
              onValueChange={(value) => {
                const picked = SPANS.find(
                  (entry) => String(entry.span) === value,
                );
                if (picked !== undefined) onResize(picked.span);
              }}
            >
              {SPANS.map(({ label, span }) => (
                <DropdownMenuRadioItem
                  key={span}
                  value={String(span)}
                  disabled={saving}
                >
                  {label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
