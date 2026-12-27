import type { ReactNode } from "react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";

import { REQUEST_INSET } from "./request-look";

export { REQUEST_TARGET as SERVICE_CARD_TARGET } from "./request-look";

/** The frame of a card about one of the bot's services. */
export function ServiceCardFrame(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className={`@container flex w-full max-w-100 min-w-0 flex-col gap-3.5 rounded-lg border border-input py-4 ${REQUEST_INSET}`}
    >
      {props.children}
    </div>
  );
}

/** Its first line: the service's mark beside what the card is about. */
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
