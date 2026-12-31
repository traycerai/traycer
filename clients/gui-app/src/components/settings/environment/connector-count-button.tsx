import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** A connector row's count: a button where pressing it leads somewhere, text where it doesn't. */
export function ConnectorCountButton(props: {
  readonly label: string;
  /** Null where the person has nothing to open from it. */
  readonly onPress: ((button: HTMLButtonElement) => void) | null;
  readonly disabled: boolean;
  /** The id of the words saying whose count this is, where a row holds several. */
  readonly describedBy: string | undefined;
}): ReactNode {
  const { onPress } = props;
  if (onPress === null)
    return (
      <span className="text-ui-sm text-muted-foreground">{props.label}</span>
    );
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={props.disabled}
      aria-describedby={props.describedBy}
      onClick={(event) => onPress(event.currentTarget)}
    >
      {props.label}
    </Button>
  );
}
