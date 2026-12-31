import { CircleDashed } from "lucide-react";

interface UnknownActivityGlyphProps {
  readonly testId: string | undefined;
}

/**
 * The current activity feed doesn't cover this host. That can be normal
 * with local-only coverage. Use a muted dashed outline to avoid competing
 * with warnings, and avoid motion that would imply progress.
 */
export function UnknownActivityGlyph(props: UnknownActivityGlyphProps) {
  return (
    <CircleDashed
      aria-hidden
      className="size-3.5 text-muted-foreground/70"
      data-testid={props.testId}
    />
  );
}
