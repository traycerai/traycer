import type { CSSProperties } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  EPIC_NODE_ICONS,
  EPIC_NODE_LABELS,
  EPIC_NODE_KINDS,
  hasCustomEpicNodeIconColors,
  type EpicNodeIconColors,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";

interface ArtifactIconColorPickerProps {
  colors: EpicNodeIconColors;
  onChange: (type: EpicNodeKind, color: string) => void;
  onReset: () => void;
}

/** A swatch for each kind of icon, as many to a line as its row has room for. */
export function EpicNodeIconColorPicker(props: ArtifactIconColorPickerProps) {
  const { colors, onChange, onReset } = props;

  return (
    <div className="flex flex-col gap-2 pt-1 pb-1.5">
      <div className="grid w-full grid-cols-[repeat(auto-fill,minmax(clamp(7rem,45%,9.75rem),1fr))] gap-2">
        {EPIC_NODE_KINDS.map((type) => {
          const Icon = EPIC_NODE_ICONS[type];
          const label = EPIC_NODE_LABELS[type];
          const color = colors[type];

          return (
            <label
              key={type}
              className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border/60 bg-background/50 px-2 py-1.5"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon
                  className="size-4 shrink-0 text-[var(--swatch)]"
                  style={{ "--swatch": color } as CSSProperties}
                />
                <span className="truncate text-ui-xs text-foreground">
                  {label}
                </span>
              </span>
              <input
                type="color"
                value={color}
                aria-label={`${label} icon color`}
                onChange={(event) => {
                  onChange(type, event.target.value);
                }}
                className="size-7 shrink-0 cursor-pointer rounded-md border border-border bg-transparent p-0"
              />
            </label>
          );
        })}
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onReset}
          disabled={!hasCustomEpicNodeIconColors(colors)}
          aria-label="Reset icon colors"
        >
          <RotateCcw className="size-3.5" />
          Reset
        </Button>
      </div>
    </div>
  );
}
