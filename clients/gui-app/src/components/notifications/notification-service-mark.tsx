import type { ReactNode } from "react";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import type { NotificationPayload } from "@/lib/notifications/payload";

/** The mark of the connector a notification is about, else `fallback`. */
export function NotificationServiceMark(props: {
  readonly payload: NotificationPayload | null;
  readonly fallback: ReactNode;
}): ReactNode {
  if (props.payload?.kind !== "connectorsPage") return props.fallback;
  return (
    <ConnectorMarkImage
      id={props.payload.service}
      className="size-4"
      fallback={props.fallback}
    />
  );
}
