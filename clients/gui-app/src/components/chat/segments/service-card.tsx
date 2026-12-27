import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  ConnectorMark,
  ConnectorMarkBox,
} from "@/components/settings/environment/connector-mark";

import { InConnectorCard, REQUEST_INSET } from "./request-look";

export { REQUEST_TARGET as SERVICE_CARD_TARGET } from "./request-look";

/** Both transcript views use the same row. Extra steps can use its full width. */
export function ServiceCardFrame(props: {
  readonly label: string;
  readonly needsAnswer: boolean;
  readonly settled: boolean;
  readonly children: ReactNode;
  readonly actions: ReactNode;
  readonly details: ReactNode;
}): ReactNode {
  return (
    <InConnectorCard value>
      <div className="@container w-full max-w-lg min-w-0">
        <section
          aria-label={props.label}
          data-request-card=""
          data-settled={props.settled ? "" : undefined}
          className={cn(
            "group/connector flex w-full min-w-0 scroll-mb-12 flex-wrap items-center gap-x-3 gap-y-3 rounded-4xl border border-input bg-foreground/5 py-3.5 text-ui-sm",
            REQUEST_INSET,
          )}
        >
          {props.needsAnswer ? (
            <span data-find-skip="" className="sr-only">
              Needs you
            </span>
          ) : null}
          <div className="min-w-0 flex-[1_1_10rem] @max-md:basis-full">
            {props.children}
          </div>
          {props.actions === null ? null : (
            <div
              data-find-skip=""
              className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 empty:hidden @max-md:w-full"
            >
              {props.actions}
            </div>
          )}
          {props.details === null ? null : (
            <div className="flex w-full min-w-0 flex-col gap-3 empty:hidden">
              {props.details}
            </div>
          )}
        </section>
      </div>
    </InConnectorCard>
  );
}

export function ConnectorIdentity(props: {
  readonly catalogueId: string;
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 items-center gap-3 @max-3xs:gap-2 @max-[10rem]:flex-wrap">
      <ConnectorMarkBox
        id={props.catalogueId}
        className={cn(
          "size-11 rounded-2xl font-semibold @max-3xs:size-8",
          props.catalogueId === "slack" && "bg-white outline outline-border",
        )}
        fallback={props.name.trim().slice(0, 1).toUpperCase()}
      />
      <div className="min-w-0 flex-1 wrap-anywhere @max-[10rem]:basis-full">
        {props.children}
      </div>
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
