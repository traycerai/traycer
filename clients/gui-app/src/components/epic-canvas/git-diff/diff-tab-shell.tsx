import {
  createContext,
  useContext,
  useState,
  type ReactNode,
  type RefCallback,
} from "react";
import { createPortal } from "react-dom";
import { FileDiff } from "lucide-react";
import { MiddleTruncatedText } from "@/components/ui/middle-truncated-text";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

const DiffTabHeaderAccessoryContext = createContext<HTMLElement | null>(null);

interface DiffTabShellProps {
  readonly primaryTitle: string;
  readonly secondaryLine: ReactNode | null;
  readonly contextLabel: string | null;
  readonly toolbar: ReactNode;
  /** Follows the tile's own width (`useTileDiffViewer`). */
  readonly measureTile: RefCallback<HTMLElement>;
  readonly children: ReactNode;
}

export function DiffTabShell({ measureTile, ...props }: DiffTabShellProps) {
  const [headerAccessoryTarget, setHeaderAccessoryTarget] =
    useState<HTMLElement | null>(null);
  // The whole diff toolbar - view mode, refresh, settings, collapse-all - is
  // `icon-sm` controls sized for a mouse. Below md they are the tile's only
  // affordances and the phone shell's hit-slop scope (header, drawer, sheets)
  // does not reach a canvas tile, so this header opts into it directly. Scope
  // only where the mobile layout is live, keeping the rule's "desktop never
  // carries the scope" invariant intact.
  const isMobileViewport = useIsMobileViewport();

  return (
    <DiffTabHeaderAccessoryContext.Provider value={headerAccessoryTarget}>
      <div
        ref={measureTile}
        className="flex h-full min-h-0 w-full flex-col bg-background [--diff-tile-sign-add:'+'] [--diff-tile-sign-delete:'−']"
      >
        <div
          data-mobile-shell-touch-scope={isMobileViewport ? "" : undefined}
          className="z-10 flex min-h-[clamp(2.5rem,5dvh,3rem)] shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-background px-3 py-2"
        >
          <div className="flex min-w-0 items-center gap-2">
            <FileDiff className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <h2 className="truncate text-ui-sm font-medium">
                {props.primaryTitle}
              </h2>
              {props.secondaryLine !== null ? (
                <div className="truncate text-ui-xs text-muted-foreground">
                  {props.secondaryLine}
                </div>
              ) : null}
              {props.contextLabel !== null ? (
                <div className="text-ui-xs text-muted-foreground">
                  <MiddleTruncatedText
                    text={props.contextLabel}
                    className={undefined}
                    data-testid={undefined}
                  />
                </div>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <div
              ref={setHeaderAccessoryTarget}
              className="flex min-w-0 items-center gap-1"
              data-testid="diff-tab-header-accessory"
            />
            {props.toolbar}
          </div>
        </div>
        {/* Ctrl/Cmd+A selects the diff body, not the whole window (#592). Shared
            by the git, PR and snapshot diff tiles, so all three opt in here; the
            title/toolbar header above stays out of the selection. */}
        <div
          data-selection-root=""
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {props.children}
        </div>
      </div>
    </DiffTabHeaderAccessoryContext.Provider>
  );
}

export function DiffTabHeaderPortal(props: {
  readonly children: ReactNode;
}): ReactNode {
  const target = useContext(DiffTabHeaderAccessoryContext);
  return target === null ? null : createPortal(props.children, target);
}

export function GitSectionStatsSummary(props: {
  readonly insertions: number;
  readonly deletions: number;
}): ReactNode {
  if (props.insertions === 0 && props.deletions === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1 py-0.5 text-ui-xs tabular-nums">
      <span className="font-medium text-success-foreground">
        +{props.insertions}
      </span>
      <span className="font-medium text-destructive">-{props.deletions}</span>
    </span>
  );
}
