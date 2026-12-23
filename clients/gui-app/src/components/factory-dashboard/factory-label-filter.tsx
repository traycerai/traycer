import { useState, type ReactNode } from "react";
import { ListFilter, X } from "lucide-react";
import {
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  parseWorkLabel,
  sameWorkLabel,
  workLabelDisplay,
  workLabelTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";

/**
 * The person's work label filter: every label must match (AND), as the
 * ledger matches them. It narrows work counts and the recent work list for
 * this visit only; messages and usage keep the whole task and say so.
 */
export function FactoryLabelFilter(props: {
  readonly labels: readonly FactoryWorkLabel[];
  readonly onChange: (labels: readonly FactoryWorkLabel[]) => void;
}): ReactNode {
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const full = props.labels.length >= FACTORY_WORK_LABEL_FILTER_MAX;
  return (
    <div
      className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
      data-testid="factory-label-filter"
    >
      <form
        className="flex min-w-0 flex-1"
        onSubmit={(event) => {
          event.preventDefault();
          const label = parseWorkLabel(draft);
          if (label === null) {
            setInvalid(true);
            return;
          }
          setDraft("");
          setInvalid(false);
          if (props.labels.some((entry) => sameWorkLabel(entry, label))) return;
          props.onChange([...props.labels, label]);
        }}
      >
        <InputGroup className="h-7">
          <InputGroupAddon align="inline-start">
            <ListFilter aria-hidden className="size-3.5" />
          </InputGroupAddon>
          <InputGroupInput
            value={draft}
            disabled={full}
            aria-label="Filter work by label"
            aria-invalid={invalid}
            aria-describedby={invalid ? "factory-label-filter-hint" : undefined}
            placeholder="Filter work by label, such as team=web"
            data-testid="factory-label-filter-input"
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
          />
        </InputGroup>
      </form>
      {invalid ? (
        <span
          id="factory-label-filter-hint"
          className="text-ui-xs text-destructive"
        >
          Use key=value.
        </span>
      ) : null}
      {props.labels.map((label) => (
        <TooltipWrapper
          key={workLabelTitle(label)}
          label={workLabelTitle(label)}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="outline"
            size="pill"
            aria-label={`Remove filter ${workLabelTitle(label)}`}
            data-testid="factory-label-filter-chip"
            onClick={() =>
              props.onChange(
                props.labels.filter((entry) => !sameWorkLabel(entry, label)),
              )
            }
          >
            {workLabelDisplay(label)}
            <X data-icon="inline-end" aria-hidden />
          </Button>
        </TooltipWrapper>
      ))}
    </div>
  );
}
