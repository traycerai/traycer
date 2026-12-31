import type { ReactNode } from "react";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { SelectItem } from "@/components/ui/select";
import {
  stagePriceLabel,
  stageProviderForShape,
  stageQuotedSize,
  type StageSize,
} from "@/lib/sandboxes/sandbox-stage-model";
import { formatMemory } from "@/lib/sandboxes/sandbox-pricing";
import {
  sandboxGrowthLabel,
  sandboxShapeLabel,
  sentenceCase,
} from "@/lib/sandboxes/sandbox-strings";

/**
 * What a listed size grows to, or the disk a fixed one comes with. `null` for
 * a size already at its largest and one whose disk is chosen separately.
 */
function sizeDetail(
  catalogue: SandboxCatalogue,
  size: StageSize,
): string | null {
  const provider = stageProviderForShape(catalogue, size);
  if (provider === null || provider.shapes === null) return null;
  const quoted = stageQuotedSize(provider, size);
  if (quoted === null) return null;
  if (quoted.grows === null) return `${formatMemory(quoted.shape.diskMb)} disk`;
  const growth = sandboxGrowthLabel(size.cpus, size.memoryMb, quoted.grows);
  return growth === null ? null : sentenceCase(growth);
}

/**
 * One size in a list of them: the size, what it grows to or its fixed disk,
 * and its price.
 */
export function SandboxSizeOption(props: {
  /** What the list's `Select` holds for this size. */
  readonly value: string;
  readonly catalogue: SandboxCatalogue;
  readonly size: StageSize;
}): ReactNode {
  const { catalogue, size } = props;
  const detail = sizeDetail(catalogue, size);
  return (
    <SelectItem value={props.value} className="[&>span:last-child]:w-full">
      <span className="flex min-w-0 flex-1 items-start justify-between gap-4 py-0.5">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span>{sandboxShapeLabel(size.cpus, size.memoryMb)}</span>
          {detail === null ? null : (
            <span className="text-ui-xs text-muted-foreground">{detail}</span>
          )}
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {stagePriceLabel(catalogue, size)}
        </span>
      </span>
    </SelectItem>
  );
}
