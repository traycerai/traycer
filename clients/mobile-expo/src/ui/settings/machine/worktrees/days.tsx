import { useState } from "react";
import {
  AUTO_CLEANUP_DAY_PRESETS,
  autoCleanupDaysError,
} from "@/components/settings/panels/worktree-auto-cleanup-copy";
import { Choice, Field } from "../../controls";
import { Problem } from "../shell/sheet";
import { plural } from "./model";

/** A number of days without activity: a preset, any time, or one typed in. */
export function InactiveDays({
  days,
  bounds,
  anyTime,
  disabled,
  onCommit,
}: {
  /** Null is any time. */
  days: number | null;
  bounds: { readonly minDays: number; readonly maxDays: number };
  /** Offers "Any time". */
  anyTime: boolean;
  disabled: boolean;
  onCommit: (days: number | null) => void;
}) {
  const presets = AUTO_CLEANUP_DAY_PRESETS.filter(
    (preset) => preset >= bounds.minDays && preset <= bounds.maxDays,
  );
  const named = days === null || presets.includes(days);
  const [custom, setCustom] = useState(!named);
  const [draft, setDraft] = useState(days === null ? "" : String(days));
  const [problem, setProblem] = useState<string | null>(null);

  function pick(next: string) {
    setProblem(null);
    setCustom(next === "custom");
    if (next === "custom") return;
    const picked = next === "any" ? null : Number(next);
    setDraft(picked === null ? "" : String(picked));
    onCommit(picked);
  }
  function commit() {
    const error = autoCleanupDaysError(draft, bounds);
    setProblem(error);
    if (error === null && Number(draft) !== days) onCommit(Number(draft));
  }

  return (
    <>
      <Choice
        label="Inactive for"
        options={[
          ...(anyTime ? ["any"] : []),
          ...presets.map(String),
          "custom",
        ]}
        value={
          custom || !named ? "custom" : days === null ? "any" : String(days)
        }
        display={(option) => {
          if (option === "any") return "Any time";
          return option === "custom" ? "Custom" : plural(Number(option), "day");
        }}
        disabled={disabled}
        onChange={pick}
      />
      {(custom || !named) && (
        <Field
          label="Days"
          placeholder={`${bounds.minDays} to ${bounds.maxDays} days`}
          keyboard="number-pad"
          value={draft}
          disabled={disabled}
          onChange={setDraft}
          onSubmit={commit}
          onBlur={commit}
        />
      )}
      {problem !== null && <Problem>{problem}</Problem>}
    </>
  );
}
