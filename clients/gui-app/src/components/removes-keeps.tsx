import type { ReactNode } from "react";

/**
 * What a removal takes and what it leaves, as two short lists: the body of a
 * question that removes something the person may not see.
 */
export function RemovesKeeps(props: {
  readonly removes: readonly string[];
  readonly keeps: readonly string[];
}): ReactNode {
  return (
    // align-ok: two labelled lists read down one left edge.
    <div
      className="flex w-full flex-col gap-3 text-left text-ui-sm"
      data-testid="removes-keeps"
    >
      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground">Removes</h3>
        <ul className="flex list-disc flex-col gap-0.5 pl-4 text-muted-foreground">
          {props.removes.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground">Keeps</h3>
        <ul className="flex list-disc flex-col gap-0.5 pl-4 text-muted-foreground">
          {props.keeps.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
