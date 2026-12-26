import { useShortKeyboardViewport } from "@/hooks/ui/use-keyboard-focus-layout";

/** What the comment is on, which a short viewport has no line to spare for. */
export function DraftTargetLine(props: { readonly label: string }) {
  const shortOfHeight = useShortKeyboardViewport();
  if (shortOfHeight) return null;
  return (
    <p className="mb-2 truncate text-ui-xs text-muted-foreground">
      {props.label}
    </p>
  );
}
