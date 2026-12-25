import {
  SANDBOX_PERIOD_LABEL,
  SANDBOX_PERIOD_UNITS,
  sandboxPeriodRefusal,
  type SandboxPeriodDraft,
  type SandboxPeriodKind,
} from "@/lib/sandboxes/sandbox-row-lines";
import { Choice, Field, Group } from "../../controls";
import { Refusal } from "./parts";

/** How long a sandbox idles before it sleeps, or sleeps before it is gone. */
export function PeriodFields({
  kind,
  draft,
  note,
  disabled,
  onChange,
}: {
  kind: SandboxPeriodKind;
  draft: SandboxPeriodDraft;
  note: string | null;
  disabled: boolean;
  onChange: (draft: SandboxPeriodDraft) => void;
}) {
  const label = SANDBOX_PERIOD_LABEL[kind];
  const refusal = sandboxPeriodRefusal(kind, draft);
  return (
    <Group
      title={label}
      footer={refusal === null ? note : <Refusal>{refusal}</Refusal>}
    >
      {draft.unit !== "never" && (
        <Field
          label={label}
          value={draft.value}
          keyboard="number-pad"
          disabled={disabled}
          onChange={(value) => onChange({ ...draft, value })}
        />
      )}
      <Choice
        label="Unit"
        menuTitle={label}
        options={SANDBOX_PERIOD_UNITS[kind]}
        value={draft.unit}
        display={(unit) => unit}
        disabled={disabled}
        onChange={(unit) => onChange({ ...draft, unit })}
      />
    </Group>
  );
}
