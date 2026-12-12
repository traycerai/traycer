import type { ReactNode } from "react";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";

const REPLY_STATUS_LABEL: Record<ExternalReplyStamp["status"], string | null> =
  {
    queued: null,
    posted: null,
    refused: "not delivered",
    unknown: null,
  };

/** The existing send tag: a tinted destructive fill, not `bg-muted`. */
export function NotDeliveredBadge(props: {
  readonly label: string;
}): ReactNode {
  return (
    <span className="shrink-0 rounded border border-destructive/40 bg-destructive/10 px-1 text-overline font-medium uppercase text-destructive">
      {props.label}
    </span>
  );
}

export function ExternalReplyStatus(props: {
  readonly status: ExternalReplyStamp["status"];
}): ReactNode {
  const label = REPLY_STATUS_LABEL[props.status];
  if (label === null) return null;
  return <NotDeliveredBadge label={label} />;
}
