import { useState, type ReactNode } from "react";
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
  sandboxPeriodMinutes,
  programRefusal,
  type SandboxPeriodDraft,
  type SandboxPeriodKind,
} from "@/lib/sandboxes/sandbox-row-lines";

function programPreset(draft: SandboxPeriodDraft): string {
  const minutes = sandboxPeriodMinutes(draft);
  if (minutes === 720 || minutes === 1440 || minutes === 4320)
    return String(minutes / 60);
  return "custom";
}

/**
 * A sandbox period as a number and a unit, with why it is refused under it.
 * The caller places the label: `SANDBOX_PERIOD_LABEL[kind]`, for this `id`.
 */
export function SandboxPeriodInput(props: {
  readonly id: string;
  readonly kind: SandboxPeriodKind;
  readonly programMaximum?: number;
  readonly draft: SandboxPeriodDraft;
  readonly disabled: boolean;
  /** Names the number. */
  readonly testId: string;
  readonly onChange: (draft: SandboxPeriodDraft) => void;
}): ReactNode {
  const { id, kind, draft } = props;
  const programs = kind === "programs";
  const [custom, setCustom] = useState(false);
  const preset = custom ? "custom" : programPreset(draft);
  const units =
    programs && draft.unit === "minutes"
      ? SANDBOX_PERIOD_UNITS.idle
      : SANDBOX_PERIOD_UNITS[kind];
  const refusal = programs
    ? programRefusal(draft, props.programMaximum ?? 720)
    : sandboxPeriodRefusal(kind, draft);
  const refusalId = `${id}-refusal`;
  const never = draft.unit === "never";
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {programs ? (
        <Select
          value={preset}
          disabled={props.disabled}
          onValueChange={(value) => {
            setCustom(value === "custom");
            if (value !== "custom") props.onChange({ value, unit: "hours" });
          }}
        >
          <SelectTrigger id={id} className="w-full" data-testid={props.testId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="12">12 hours</SelectItem>
            <SelectItem value="24">24 hours</SelectItem>
            <SelectItem value="72">72 hours</SelectItem>
            <SelectItem value="custom">Custom</SelectItem>
          </SelectContent>
        </Select>
      ) : null}
      {!programs || preset === "custom" ? (
        <div className="flex min-w-0 gap-2">
          <Input
            id={programs ? `${id}-custom` : id}
            aria-label={programs ? "Custom duration" : undefined}
            inputMode="numeric"
            // The draft keeps its number under `never`, for a unit picked after it.
            value={never ? "" : draft.value}
            disabled={props.disabled || never}
            aria-invalid={refusal !== null}
            aria-describedby={refusal === null ? undefined : refusalId}
            data-testid={programs ? `${props.testId}-custom` : props.testId}
            onChange={(event) => {
              if (programs) setCustom(true);
              props.onChange({ ...draft, value: event.target.value });
            }}
          />
          <Select
            value={draft.unit}
            disabled={props.disabled}
            onValueChange={(value) => {
              const unit = units.find((candidate) => candidate === value);
              if (unit === undefined) return;
              if (programs) setCustom(true);
              props.onChange({ ...draft, unit });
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
      ) : null}
      {refusal === null ? null : (
        <p id={refusalId} role="alert" className="text-ui-xs text-destructive">
          {refusal}
        </p>
      )}
    </div>
  );
}

export function SleepNotice(props: {
  readonly programs: SandboxPeriodDraft;
  readonly resting: SandboxPeriodDraft;
  readonly maximum: number;
}): ReactNode {
  const programs = sandboxPeriodMinutes(props.programs);
  const deletion = sandboxPeriodMinutes(props.resting);
  if (
    programs === null ||
    programRefusal(props.programs, props.maximum) !== null ||
    Number.isNaN(deletion)
  )
    return null;
  const limited = deletion !== null && deletion <= programs;
  const { value, unit } = limited ? props.resting : props.programs;
  const duration = `${value} ${Number(value) === 1 ? unit.slice(0, -1) : unit}`;
  return (
    <section
      data-testid="sleep-notice"
      className="col-span-full flex flex-col gap-2 text-ui-xs"
    >
      {limited ? (
        <p className="font-medium text-warning-foreground">
          Scheduled deletion limits this sleep to {duration}.
        </p>
      ) : (
        <p>After {duration}, only files are kept.</p>
      )}
      <p className="text-muted-foreground">
        If programs can’t resume, unsaved work is lost.
      </p>
    </section>
  );
}
