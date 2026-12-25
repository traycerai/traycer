import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";

/** How a service stopped sending a bot its incidents. */
export interface EndedConnection {
  readonly reason: "access_ended" | "disconnected";
  /** When it did, in epoch milliseconds. */
  readonly at: number;
  /** Who disconnected it. */
  readonly byName: string | null;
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
  if (reason === "access_ended")
    return {
      title: `${name} access ended`,
      detail: `No incidents since ${time}`,
    };
  return {
    title: `${name} disconnected`,
    detail: byName === null ? time : `By ${byName}, ${time}`,
  };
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
