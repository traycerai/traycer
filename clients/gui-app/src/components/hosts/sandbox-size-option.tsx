import type { ReactNode } from "react";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { SelectItem } from "@/components/ui/select";
import {
  stageGrowth,
  stagePriceLabel,
  type StageSize,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  sandboxGrowthLabel,
  sandboxShapeLabel,
  sentenceCase,
} from "@/lib/sandboxes/sandbox-strings";

/** One size in a list of them: the size, what it grows to, and its price. */
export function SandboxSizeOption(props: {
  /** What the list's `Select` holds for this size. */
  readonly value: string;
  readonly catalogue: SandboxCatalogue;
  readonly size: StageSize;
}): ReactNode {
  const { catalogue, size } = props;
  const growth = sandboxGrowthLabel(
    size.cpus,
    size.memoryMb,
    stageGrowth(catalogue, size),
  );
  return (
    <SelectItem value={props.value} className="[&>span:last-child]:w-full">
      <span className="flex min-w-0 flex-1 items-start justify-between gap-4 py-0.5">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span>{sandboxShapeLabel(size.cpus, size.memoryMb)}</span>
          {growth === null ? null : (
            <span className="text-ui-xs text-muted-foreground">
              {sentenceCase(growth)}
            </span>
          )}
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {stagePriceLabel(catalogue, size)}
        </span>
      </span>
    </SelectItem>
  );
}
