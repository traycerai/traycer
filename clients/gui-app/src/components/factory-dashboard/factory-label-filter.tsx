import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { X } from "lucide-react";
import {
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { focusWentToMenu } from "@/components/factory-dashboard/dashboard-menu-focus";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useWorkItemsListQuery } from "@/hooks/factory-dashboard/use-work-items-list-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  parseWorkLabel,
  sameWorkLabel,
  suggestedWorkLabels,
  workLabelDisplay,
  workLabelKey,
  workLabelTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";

/**
 * The person's work label filter: every label must match (AND), as the
 * ledger matches them. It narrows the figures and lists of work for this
 * visit only; anything a label cannot narrow says so in place of its figure.
 */
export function FactoryLabelFilter(props: {
  readonly labels: readonly FactoryWorkLabel[];
  readonly onChange: (labels: readonly FactoryWorkLabel[]) => void;
  /** Nothing is filtered and nothing is being typed. */
  readonly onClose: () => void;
}): ReactNode {
  const { labels, onChange, onClose } = props;
  const [typing, setTyping] = useState(labels.length === 0);
  const addButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Focus the field while it is open, and the button that opens it otherwise.
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (field.current ?? addButton.current)?.focus();
  });
  const stopTyping = (keepFocus: boolean): void => {
    setTyping(false);
    refocus.current = keepFocus;
    if (labels.length === 0) onClose();
  };
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2"
      data-testid="factory-label-filter"
    >
      {labels.map((label) => (
        <TooltipWrapper
          key={workLabelKey(label)}
          label={workLabelTitle(label)}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="secondary"
            size="pill"
            aria-label={`Remove filter ${workLabelDisplay(label)}`}
            data-testid="factory-label-filter-chip"
            onClick={() => {
              const rest = labels.filter(
                (entry) => !sameWorkLabel(entry, label),
              );
              onChange(rest);
              if (rest.length === 0 && !typing) onClose();
              else refocus.current = true;
            }}
          >
            {workLabelDisplay(label)}
            <X
              data-icon="inline-end"
              data-usage-export-exclude=""
              aria-hidden
            />
          </Button>
        </TooltipWrapper>
      ))}
      {typing ? (
        <LabelField
          field={field}
          labels={labels}
          onAdd={(label) => {
            setTyping(false);
            refocus.current = true;
            // The filter can fill while the field is open, from a row's label.
            if (labels.length >= FACTORY_WORK_LABEL_FILTER_MAX) return;
            if (labels.some((entry) => sameWorkLabel(entry, label))) return;
            onChange([...labels, label]);
          }}
          onCancel={stopTyping}
        />
      ) : (
        <Button
          ref={addButton}
          type="button"
          variant="underlined"
          size="inline-xs"
          disabled={labels.length >= FACTORY_WORK_LABEL_FILTER_MAX}
          data-dashboard-menu-focus=""
          data-usage-export-exclude=""
          data-testid="factory-label-filter-add"
          onClick={() => setTyping(true)}
        >
          Add a label
        </Button>
      )}
    </div>
  );
}

const LABEL_SUGGESTIONS_MAX = 8;

/** A label to type, or to pick from those on the work in view. */
function LabelField(props: {
  readonly field: RefObject<HTMLInputElement | null>;
  /** The labels already filtered by. */
  readonly labels: readonly FactoryWorkLabel[];
  readonly onAdd: (label: FactoryWorkLabel) => void;
  /** Whether the focus was in the field, and needs somewhere to go. */
  readonly onCancel: (keepFocus: boolean) => void;
}): ReactNode {
  const { field } = props;
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const suggestions = useLabelsInView(props.labels, draft);
  useLayoutEffect(() => {
    field.current?.focus();
  }, [field]);
  const cancelOnEscape = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    props.onCancel(true);
  };
  return (
    <form
      className="flex min-w-0 flex-wrap items-center gap-2"
      data-usage-export-exclude=""
      onSubmit={(event) => {
        event.preventDefault();
        const typed = draft.trim().toLowerCase();
        const label =
          suggestions.find(
            (entry) => workLabelDisplay(entry).toLowerCase() === typed,
          ) ?? parseWorkLabel(draft);
        if (label === null) setInvalid(true);
        else props.onAdd(label);
      }}
    >
      <Input
        ref={field}
        size="xs"
        className="w-56 max-w-full"
        value={draft}
        aria-label="Filter work by label"
        aria-invalid={invalid}
        aria-describedby={invalid ? "factory-label-filter-hint" : undefined}
        placeholder="key: value"
        data-dashboard-menu-focus=""
        data-testid="factory-label-filter-input"
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={(event) => {
          // On its way to one of the suggestions.
          if (event.currentTarget.form?.contains(event.relatedTarget)) return;
          if (draft.trim() === "" && !focusWentToMenu(event))
            props.onCancel(false);
        }}
        onKeyDown={cancelOnEscape}
      />
      {invalid ? (
        <span
          id="factory-label-filter-hint"
          className="text-ui-xs text-destructive"
        >
          Write a label as key: value.
        </span>
      ) : null}
      {suggestions.slice(0, LABEL_SUGGESTIONS_MAX).map((label) => (
        <TooltipWrapper
          key={workLabelKey(label)}
          label={workLabelTitle(label)}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="outline"
            size="pill"
            data-testid="factory-label-filter-suggestion"
            onClick={() => props.onAdd(label)}
            onKeyDown={cancelOnEscape}
          >
            {workLabelDisplay(label)}
          </Button>
        </TooltipWrapper>
      ))}
    </form>
  );
}

/** The labels on the newest work in view, commonest first. */
function useLabelsInView(
  labels: readonly FactoryWorkLabel[],
  draft: string,
): readonly FactoryWorkLabel[] {
  const { client, epicId, hostId, open, range } = useDashboardTabScope();
  const supported = useHostSupportsMethod(hostId, "host.work.items.list");
  const { data } = useWorkItemsListQuery({
    client,
    hostId,
    epicId,
    windowDays: range.windowDays,
    basis: "delivered",
    state: null,
    kinds: null,
    labels: labels.length === 0 ? null : labels,
    limit: FACTORY_ITEMS_WIDGET_LIMIT_MAX,
    enabled: open && supported,
  });
  return useMemo(
    () => suggestedWorkLabels(data?.items ?? [], labels, draft),
    [data, draft, labels],
  );
}
