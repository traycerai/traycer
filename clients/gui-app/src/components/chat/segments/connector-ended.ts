import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";

/** How a service stopped sending a bot its incidents. */
export interface EndedConnection {
  readonly reason:
    | "access_ended"
    | "webhook_off"
    | "webhook_deleted"
    | "disconnected";
  /** When it did, in epoch milliseconds. */
  readonly at: number;
  /** Who disconnected it. */
  readonly byName: string | null;
}

/** Whether the connection still stands, and only its webhook sends nothing. */
export function endedByWebhook(ended: EndedConnection | undefined): boolean {
  return ended?.reason === "webhook_off" || ended?.reason === "webhook_deleted";
}

/** "09:14", "yesterday 09:14", then the day alone. */
export function endedTime(at: number, now: number): string {
  const day = courierDayLabel(at, now);
  if (day === "Today") return courierClockLabel(at);
  return day === "Yesterday" ? `yesterday ${courierClockLabel(at)}` : day;
}

/** "PagerDuty access ended", and "No incidents since 09:14". */
export function endedLines(
  name: string,
  { reason, at, byName }: EndedConnection,
  now: number,
): { readonly title: string; readonly detail: string } {
  const time = endedTime(at, now);
  switch (reason) {
    case "access_ended":
      return {
        title: `${name} access ended`,
        detail: `No incidents since ${time}`,
      };
    // When it stopped isn't known, only when that was found.
    case "webhook_off":
      return { title: `${name} webhook off`, detail: "No incidents arrive" };
    case "webhook_deleted":
      return {
        title: `${name} webhook deleted`,
        detail: "No incidents arrive",
      };
    case "disconnected":
      return {
        title: `${name} disconnected`,
        detail: byName === null ? time : `By ${byName}, ${time}`,
      };
  }
}

/** "acme · by Sam Rivera", once it is connected again. */
export function connectedAgainDetail(
  account: string | null,
  connectedBy: string | null,
): string {
  return [account, connectedBy === null ? null : `by ${connectedBy}`]
    .filter((part) => part !== null)
    .join(" · ");
}
