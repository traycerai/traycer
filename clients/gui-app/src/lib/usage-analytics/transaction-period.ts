import type { CreditTransactionsRequest } from "@traycer-clients/shared/auth/credit-transactions";
import {
  calendarWindowStart,
  lastNCalendarDays,
} from "@/lib/usage-analytics/day-window";

/** The first and last day a person chose, as `YYYY-MM-DD`; "" for one left open. */
export interface TransactionDates {
  readonly from: string;
  readonly to: string;
}

export const TRANSACTIONS_MAX_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What to read, or what is wrong with the chosen days. */
export type TransactionPeriod =
  | ({ readonly kind: "ready" } & Pick<
      CreditTransactionsRequest,
      "from" | "to"
    >)
  | { readonly kind: "invalid"; readonly message: string };

/** Today in the viewer's zone, as `YYYY-MM-DD`. */
export function calendarToday(timeZone: string, nowMs: number): string {
  return lastNCalendarDays(1, timeZone, nowMs)[0];
}

/** The last `windowDays` days, today included, as the other panes count them. */
export function trailingTransactionPeriod(
  windowDays: number,
  timeZone: string,
  nowMs: number,
): TransactionPeriod {
  return {
    kind: "ready",
    from: isoAt(calendarWindowStart(windowDays, timeZone, nowMs)),
    to: null,
  };
}

/** The chosen days, both included. */
export function chosenTransactionPeriod(
  dates: TransactionDates,
  timeZone: string,
  nowMs: number,
): TransactionPeriod {
  const today = Date.parse(calendarToday(timeZone, nowMs));
  const first = Date.parse(dates.from);
  const last = Date.parse(dates.to);
  if (Number.isNaN(first) || Number.isNaN(last))
    return invalid("Choose a first and a last day.");
  if (last > today) return invalid("The last day can't be after today.");
  if (first > last) return invalid("The first day is after the last day.");
  if ((last - first) / DAY_MS >= TRANSACTIONS_MAX_DAYS)
    return invalid(`Choose ${String(TRANSACTIONS_MAX_DAYS)} days or fewer.`);
  // The start of a day so many calendar days before today.
  const startOf = (day: number): number =>
    calendarWindowStart((today - day) / DAY_MS + 1, timeZone, nowMs);
  return {
    kind: "ready",
    from: isoAt(startOf(first)),
    to: last === today ? null : isoAt(startOf(last + DAY_MS) - 1),
  };
}

function invalid(message: string): TransactionPeriod {
  return { kind: "invalid", message };
}

function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}
