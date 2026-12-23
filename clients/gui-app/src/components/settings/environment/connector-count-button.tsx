import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** A connector row's count: a button for whoever may change it, text for everybody else. */
export function ConnectorCountButton(props: {
  readonly label: string;
  /** Null for a person who may not change what is counted. */
  readonly onPress: ((button: HTMLButtonElement) => void) | null;
  readonly disabled: boolean;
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
      onClick={(event) => onPress(event.currentTarget)}
    >
      {props.label}
    </Button>
  );
}
