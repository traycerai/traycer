import type { ReactNode } from "react";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * An artifact's own controls on the phone: one flat row across the tile, under
 * the bar that names it, as the browser tab has. It makes way for a comment
 * box that needs the whole of a phone's screen.
 */
export function ArtifactTileRow(props: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      role="toolbar"
      aria-label={props.label}
      data-mobile-shell-touch-scope=""
      className="flex min-h-11 w-full shrink-0 items-center gap-1 border-b border-border bg-canvas px-2 pointer-coarse:touch-chrome group-data-[dock-fills-screen=true]/tile:hidden"
    >
      {props.children}
    </div>
  );
}
