import { useId, type ReactNode } from "react";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  usageOwnerValue,
  type UsageOwnerOption,
} from "@/lib/usage-analytics/usage-owner-scope";

export interface UsageOwnerPickerProps {
  readonly options: readonly UsageOwnerOption[];
  /** `null` while the default is still resolving and nothing is picked. */
  readonly owner: UsageOwnerScope | null;
  readonly onChange: (owner: UsageOwnerScope) => void;
}

/**
 * The dashboard's "Usage for" scope: one environment, or the person's usage
 * from computers in no environment. Same Select as the host filter beside it.
 */
export function UsageOwnerPicker(props: UsageOwnerPickerProps): ReactNode {
  const labelId = useId();
  const environments = props.options.filter(
    (option) => option.owner.kind === "environment",
  );
  const unowned = props.options.filter(
    (option) => option.owner.kind === "none",
  );
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span id={labelId} className="text-ui-xs text-muted-foreground">
        Usage for
      </span>
      <Select
        // "" until the owner resolves: Radix shows the placeholder for it.
        value={props.owner === null ? "" : usageOwnerValue(props.owner)}
        onValueChange={(value) => {
          const option = props.options.find((entry) => entry.value === value);
          if (option !== undefined) props.onChange(option.owner);
        }}
      >
        <SelectTrigger
          size="sm"
          aria-labelledby={labelId}
          className="max-w-48"
          data-testid="usage-owner-picker"
        >
          <SelectValue
            placeholder={
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
            }
          />
        </SelectTrigger>
        <SelectContent>
          {environments.map((option) => (
            <UsageOwnerItem key={option.value} option={option} />
          ))}
          {environments.length > 0 && unowned.length > 0 ? (
            <SelectSeparator />
          ) : null}
          {unowned.map((option) => (
            <UsageOwnerItem key={option.value} option={option} />
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function UsageOwnerItem(props: {
  readonly option: UsageOwnerOption;
}): ReactNode {
  return (
    <SelectItem
      value={props.option.value}
      data-testid={`usage-owner-option-${props.option.value}`}
    >
      {props.option.name}
    </SelectItem>
  );
}
