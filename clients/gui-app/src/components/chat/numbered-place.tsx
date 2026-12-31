import type { ReactNode } from "react";

/** A line that ends in a place. Cut short, it keeps the number after it. */
export function NumberedPlace(props: {
  /** From `threadNumber`. */
  readonly number: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const { number, children } = props;
  if (number === null)
    return <span className="min-w-0 truncate">{children}</span>;
  return (
    <span className="min-w-0 truncate">
      <span className="inline-flex max-w-full align-bottom">
        <span className="min-w-0 truncate">{children}</span>
        <span className="shrink-0 whitespace-pre">{` ${number}`}</span>
      </span>
    </span>
  );
}
