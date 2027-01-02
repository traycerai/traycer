import type { ReactNode } from "react";
import { DialogDescription } from "@/components/ui/dialog";

/**
 * What the action takes with it, one fact per line, as the description of a
 * `ConfirmDestructiveDialog` that `asksInLists`.
 */
export function ConfirmFacts(props: {
  readonly facts: readonly string[];
}): ReactNode {
  return (
    <div className="px-5 pt-1.5 pb-5">
      <DialogDescription asChild>
        <ul className="list-disc space-y-1 pl-4">
          {props.facts.map((fact) => (
            <li key={fact} className="wrap-anywhere">
              {fact}
            </li>
          ))}
        </ul>
      </DialogDescription>
    </div>
  );
}
