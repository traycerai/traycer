import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SANDBOX_PERIOD_LABEL,
  SANDBOX_PERIOD_UNITS,
  sandboxPeriodRefusal,
  type SandboxPeriodDraft,
  type SandboxPeriodKind,
} from "@/lib/sandboxes/sandbox-row-lines";

/**
 * A sandbox period as a number and a unit, with why it is refused under it.
 * The caller places the label: `SANDBOX_PERIOD_LABEL[kind]`, for this `id`.
 */
export function SandboxPeriodInput(props: {
  readonly id: string;
  readonly kind: SandboxPeriodKind;
  readonly draft: SandboxPeriodDraft;
  readonly disabled: boolean;
  /** Names the number. */
  readonly testId: string;
  readonly onChange: (draft: SandboxPeriodDraft) => void;
}): ReactNode {
  const { id, kind, draft } = props;
  const units = SANDBOX_PERIOD_UNITS[kind];
  const refusal = sandboxPeriodRefusal(kind, draft);
  const refusalId = `${id}-refusal`;
  const never = draft.unit === "never";
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 gap-2">
        <Input
          id={id}
          inputMode="numeric"
          // The draft keeps its number under `never`, for a unit picked after it.
          value={never ? "" : draft.value}
          disabled={props.disabled || never}
          aria-invalid={refusal !== null}
          aria-describedby={refusal === null ? undefined : refusalId}
          data-testid={props.testId}
          onChange={(event) =>
            props.onChange({ ...draft, value: event.target.value })
          }
        />
        <Select
          value={draft.unit}
          disabled={props.disabled}
          onValueChange={(value) => {
            const unit = units.find((candidate) => candidate === value);
            if (unit !== undefined) props.onChange({ ...draft, unit });
          }}
        >
          <SelectTrigger
            className="w-28 shrink-0"
            aria-label={`${SANDBOX_PERIOD_LABEL[kind]} unit`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {units.map((unit) => (
              <SelectItem key={unit} value={unit}>
                {unit}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {refusal === null ? null : (
        <p id={refusalId} role="alert" className="text-ui-xs text-destructive">
          {refusal}
        </p>
      )}
    </div>
  );
}
