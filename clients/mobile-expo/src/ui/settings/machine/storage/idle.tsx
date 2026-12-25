import { useState } from "react";
import {
  formatIdleSeconds,
  IDLE_UNIT_LABELS,
  IDLE_UNIT_SECONDS,
  idleDurationError,
  idlePresetsWithin,
  idleUnitFor,
  idleUnitsFor,
  type IdleUnit,
} from "@/components/settings/panels/chat-auto-archive-copy";
import { Choice, Field } from "../../controls";

/** How long an agent stays idle: a named time, or a number and a unit. */
export function IdleTime({
  seconds,
  bounds,
  disabled,
  onCommit,
}: {
  seconds: number;
  bounds: { readonly minSeconds: number; readonly maxSeconds: number };
  disabled: boolean;
  onCommit: (seconds: number) => void;
}) {
  const presets = idlePresetsWithin(bounds);
  const shownUnit = idleUnitFor(seconds);
  const [custom, setCustom] = useState(!presets.includes(seconds));
  const [amount, setAmount] = useState(
    String(seconds / IDLE_UNIT_SECONDS[shownUnit]),
  );
  const [unit, setUnit] = useState<IdleUnit>(shownUnit);
  const [error, setError] = useState<string | null>(null);

  function commit(nextUnit: IdleUnit) {
    const problem = idleDurationError(amount, nextUnit, bounds);
    setError(problem);
    const next = Number(amount.trim()) * IDLE_UNIT_SECONDS[nextUnit];
    if (problem === null && next !== seconds) onCommit(next);
  }

  return (
    <>
      <Choice
        label="Archive after"
        detail="Time since the agent's last activity"
        options={[...presets.map(String), "custom"]}
        value={custom ? "custom" : String(seconds)}
        disabled={disabled}
        display={(option) =>
          option === "custom" ? "Custom…" : formatIdleSeconds(Number(option))
        }
        onChange={(option) => {
          setCustom(option === "custom");
          if (option !== "custom") onCommit(Number(option));
        }}
      />
      {custom && (
        <>
          <Field
            label="Custom idle time"
            value={amount}
            onChange={setAmount}
            keyboard="number-pad"
            disabled={disabled}
            onBlur={() => commit(unit)}
          />
          <Choice
            label="Unit"
            detail={error ?? undefined}
            options={idleUnitsFor(shownUnit)}
            value={unit}
            disabled={disabled}
            display={(option) => IDLE_UNIT_LABELS[option]}
            onChange={(next) => {
              setUnit(next);
              commit(next);
            }}
          />
        </>
      )}
    </>
  );
}
