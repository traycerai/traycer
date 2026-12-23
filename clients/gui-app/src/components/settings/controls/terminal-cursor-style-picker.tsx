import { SEGMENT_TRACK_CLASS, segmentClass } from "@/components/ui/segment";
import { cn } from "@/lib/utils";
import type { TerminalCursorStyle } from "@/stores/settings/settings-store";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
interface TerminalCursorStylePickerProps {
  value: TerminalCursorStyle;
  onChange: (next: TerminalCursorStyle) => void;
}

// iTerm2 shows the cursor shape itself as each choice rather than a word, which
// reads instantly and needs no translation. Each option renders a mini
// terminal cell drawing the actual glyph. Block sits in the middle so the two
// thin shapes flank it symmetrically.
const STYLES: ReadonlyArray<{ id: TerminalCursorStyle; label: string }> = [
  { id: "bar", label: "Bar" },
  { id: "block", label: "Block" },
  { id: "underline", label: "Underline" },
];

// The lit part of the cell; `currentColor` follows the button's text color so
// the active glyph brightens with the surrounding foreground.
const SHAPE_CLASS: Record<TerminalCursorStyle, string> = {
  block: "inset-[2px_1px]",
  bar: "top-[2px] bottom-[2px] left-0 w-0.5",
  underline: "right-[1px] bottom-[2px] left-0 h-0.5",
};

export function TerminalCursorStylePicker(
  props: TerminalCursorStylePickerProps,
) {
  const { value, onChange } = props;
  return (
    <div
      role="group"
      aria-label="Terminal cursor style"
      className={cn("inline-flex", SEGMENT_TRACK_CLASS)}
    >
      {STYLES.map((style) => {
        const active = style.id === value;
        return (
          <TooltipWrapper
            key={style.id}
            label={style.label}
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <button
              type="button"
              aria-pressed={active}
              aria-label={style.label}
              onClick={() => {
                onChange(style.id);
              }}
              className={segmentClass(active)}
            >
              <span className="relative block h-4.5 w-[0.55rem] text-current">
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute rounded-xs bg-current",
                    SHAPE_CLASS[style.id],
                  )}
                />
              </span>
            </button>
          </TooltipWrapper>
        );
      })}
    </div>
  );
}
