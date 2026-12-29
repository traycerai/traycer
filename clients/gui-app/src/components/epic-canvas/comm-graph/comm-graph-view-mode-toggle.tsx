/**
 * Picks which renderer draws the communication graph: the office floor or the
 * node graph.
 *
 * A segmented control rather than an icon that cycles: both renderings are
 * first-class and neither is a "detail" of the other, so the control names them
 * and shows which one is live. It floats over the canvas in BOTH modes - the
 * way back has to be visible from wherever you are. The canvas places it.
 */
import { Building2, Waypoints } from "lucide-react";
import { OverflowButtonTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import type { CommGraphTileViewState } from "@/stores/epics/canvas/types";

export type CommGraphViewMode = CommGraphTileViewState["mode"];

export interface CommGraphViewModeToggleProps {
  readonly mode: CommGraphViewMode;
  readonly onModeChange: (mode: CommGraphViewMode) => void;
}

interface ModeOption {
  readonly mode: CommGraphViewMode;
  readonly label: string;
  readonly testId: string;
  readonly Icon: typeof Building2;
}

const MODE_OPTIONS: ReadonlyArray<ModeOption> = [
  {
    mode: "office",
    label: "Office",
    testId: "comm-graph-mode-office",
    Icon: Building2,
  },
  {
    mode: "graph",
    label: "Graph",
    testId: "comm-graph-mode-graph",
    Icon: Waypoints,
  },
];

export function CommGraphViewModeToggle(props: CommGraphViewModeToggleProps) {
  const { mode, onModeChange } = props;
  return (
    <div
      className="flex min-w-0 items-center gap-0.5 rounded-md border border-border bg-popover p-0.5 shadow-xs"
      data-comm-graph-view-modes=""
      data-testid="comm-graph-mode-toggle"
    >
      {MODE_OPTIONS.map((option) => {
        const active = option.mode === mode;
        return (
          <OverflowButtonTooltip key={option.mode} label={option.label}>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="min-w-0 shrink"
              // `aria-pressed` rather than a radio group: each button is a toggle
              // whose pressed state is the whole state, and assistive tech reads
              // the pair correctly without a group label to invent.
              aria-pressed={active}
              data-testid={option.testId}
              onClick={() => onModeChange(option.mode)}
            >
              <option.Icon data-icon="inline-start" aria-hidden />
              <span
                data-comm-graph-mode-name=""
                className="truncate comm-graph-short:sr-only"
              >
                {option.label}
              </span>
            </Button>
          </OverflowButtonTooltip>
        );
      })}
    </div>
  );
}
