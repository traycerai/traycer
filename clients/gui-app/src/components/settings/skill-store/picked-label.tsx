import type { ReactNode } from "react";

/** What is picked, on a closed picker. On a `quiet` one, in a table's row, what follows a comma takes a line of its own. */
export function PickedLabel(props: {
  readonly label: string;
  readonly look: "boxed" | "quiet";
}): ReactNode {
  const { label } = props;
  const comma = label.indexOf(", ");
  if (props.look === "boxed" || comma === -1) return label;
  return (
    <span className="flex min-w-0 flex-col text-left leading-tight">
      <span>
        {label.slice(0, comma)}
        <span className="sr-only">, </span>
      </span>
      <span className="text-ui-xs text-muted-foreground">
        {label.slice(comma + 2)}
      </span>
    </span>
  );
}
