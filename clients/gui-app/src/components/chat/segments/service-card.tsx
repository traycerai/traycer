import type { ReactNode } from "react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";

/** A card's button: 44px tall on a narrow column, where it is tapped. */
export const SERVICE_CARD_TARGET = "@max-md:min-h-11";

/** A card's first line: the service's mark beside what the card is about. */
export function ServiceCardHead(props: {
  readonly name: string;
  readonly catalogueId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <ConnectorMark name={props.name} catalogueId={props.catalogueId} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {props.children}
      </div>
    </div>
  );
}

/** Its last line, at the card's end: the answers, or what came of them. */
export function ServiceCardActions(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      data-find-skip=""
      className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2"
    >
      {props.children}
    </div>
  );
}
