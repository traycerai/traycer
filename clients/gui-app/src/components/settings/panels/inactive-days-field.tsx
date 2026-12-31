import { useCallback, useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AUTO_CLEANUP_DAY_PRESETS,
  autoCleanupDaysError,
} from "@/components/settings/panels/worktree-auto-cleanup-copy";

/**
 * A whole number of days: five presets plus a validated free value.
 *
 * The caller supplies the bounds, so the control never offers a value its
 * owner is about to refuse.
 */
export function InactiveDaysField(props: {
  /** `null` = no threshold chosen yet; the free field is empty. */
  readonly days: number | null;
  readonly bounds: { readonly minDays: number; readonly maxDays: number };
  readonly disabled: boolean;
  readonly onCommitDays: (days: number) => void;
}): ReactNode {
  const { bounds, days: committed, disabled, onCommitDays } = props;
  const errorId = useId();
  const committedText = committed === null ? "" : String(committed);
  const [draft, setDraft] = useState(committedText);
  const [hasLocalEdit, setHasLocalEdit] = useState(false);
  // Adjusted during render (React's documented way to sync state off a
  // changing external value): a write landing elsewhere reaches the field, but
  // never mid-edit.
  const [error, setError] = useState<string | null>(null);
  if (!hasLocalEdit && draft !== committedText) {
    setDraft(committedText);
    setError(null);
  }

  const commitDraft = useCallback(
    (value: string) => {
      // Leaving a field that never held a value is not an attempt to set one.
      if (committed === null && value.trim().length === 0) {
        setHasLocalEdit(false);
        setError(null);
        return;
      }
      const validationError = autoCleanupDaysError(value, bounds);
      setError(validationError);
      if (validationError !== null) return;
      setHasLocalEdit(false);
      const days = Number(value.trim());
      if (days === committed) return;
      onCommitDays(days);
    },
    [bounds, committed, onCommitDays],
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="text-ui-xs font-medium text-foreground">
        Inactive for
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {/* Presets commit without the custom input's validation, so a preset
            the bounds exclude is not offered at all rather than being a button
            that sends a value that will be refused. */}
        {AUTO_CLEANUP_DAY_PRESETS.filter(
          (days) => days >= bounds.minDays && days <= bounds.maxDays,
        ).map((days) => (
          <Button
            key={days}
            type="button"
            size="sm"
            variant={days === committed ? "secondary" : "outline"}
            aria-pressed={days === committed}
            disabled={disabled}
            onClick={() => {
              setHasLocalEdit(false);
              setError(null);
              setDraft(String(days));
              if (days !== committed) onCommitDays(days);
            }}
          >
            {days} days
          </Button>
        ))}
        <Input
          value={draft}
          inputMode="numeric"
          aria-label="Custom inactivity days"
          aria-invalid={error !== null}
          aria-describedby={error !== null ? errorId : undefined}
          disabled={disabled}
          className="h-8 w-[min(30vw,4.5rem)]"
          onChange={(event) => {
            setDraft(event.target.value);
            setHasLocalEdit(true);
            setError(null);
          }}
          onBlur={(event) => commitDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          size="sm"
        />
        <span className="text-ui-xs text-muted-foreground">days</span>
      </div>
      {error !== null ? (
        <p id={errorId} role="alert" className="text-ui-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
