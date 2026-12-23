import type { CSSProperties } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  EPIC_NODE_ICONS,
  EPIC_NODE_LABELS,
  EPIC_NODE_KINDS,
  DEFAULT_EPIC_NODE_ICON_COLORS,
  type EpicNodeIconColors,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";

interface EpicNodeIconColorPickerProps {
  readonly colors: EpicNodeIconColors;
  readonly onChange: (type: EpicNodeKind, color: string) => void;
  readonly onReset: () => void;
}

/** One color well per type, and the way back to the standard colors. */
export function EpicNodeIconColorPicker(props: EpicNodeIconColorPickerProps) {
  const { colors, onChange, onReset } = props;
  const hasCustomColors = EPIC_NODE_KINDS.some(
    (type) => colors[type] !== DEFAULT_EPIC_NODE_ICON_COLORS[type],
  );

  return (
    <div className="@container flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 @lg:grid-cols-3">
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
      {hasCustomColors ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-end"
          onClick={onReset}
        >
          <RotateCcw className="size-3.5" />
          Reset icon colors
        </Button>
      ) : null}
    </div>
  );
}
