/**
 * What the drawing says at a position that shows no agent. Each canvas draws it
 * over its own area, and drags and clicks go through it. It has a plate of its
 * own, because the office draws its rooms where it stands.
 */
export function CommGraphQuietLine(props: {
  /** The agents shown at the position, not the ones with a place there. */
  readonly shownAgentIds: ReadonlySet<string>;
}) {
  if (props.shownAgentIds.size > 0) return null;
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-ui-sm text-muted-foreground">
      <p
        data-testid="comm-graph-quiet-line"
        className="rounded-md bg-background px-2 py-1"
      >
        No agents to show at this point.
      </p>
    </div>
  );
}
