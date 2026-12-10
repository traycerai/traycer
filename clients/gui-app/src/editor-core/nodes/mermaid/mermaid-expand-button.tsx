import type { ReactNode } from "react";

interface MermaidExpandButtonProps {
  readonly ariaLabel: string;
  readonly children: ReactNode;
  readonly onExpand: () => void;
}

/** Makes the rendered diagram itself the fullscreen affordance. */
export function MermaidExpandButton(props: MermaidExpandButtonProps) {
  return (
    <button
      type="button"
      className="tc-node-mermaid__expand"
      aria-label={`Expand diagram: ${props.ariaLabel}`}
      // Like the block toolbar, a mouse press leaves focus where it was.
      // Focus left on a clicked diagram kept its block's toolbar showing
      // after the fullscreen view closed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onExpand}
    >
      <span className="tc-node-mermaid__svg">{props.children}</span>
    </button>
  );
}
