import { CircleDashed } from "lucide-react";

interface UnknownActivityGlyphProps {
  readonly testId: string | undefined;
}

/**
 * This device receives no activity data for an unserved host. That can be
 * normal with local-only coverage. Use a muted dashed outline so it does
 * not compete with warnings, and avoid motion that would imply progress.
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
