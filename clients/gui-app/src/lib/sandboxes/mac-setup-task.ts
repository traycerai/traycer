import type {
  SandboxBooking,
  SandboxTermOffer,
} from "@traycer/protocol/host/sandbox-booking";
import type {
  SandboxSummary,
  SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import { sortSandboxRows } from "./sandbox-row-lines";

type ReuseOffer = Extract<SandboxTermOffer, { kind: "reuse" }>;
type Payer = SandboxBooking["payer"];

export type MacSetupTarget =
  | { kind: "sandbox"; name: string; row: SandboxSummary }
  | { kind: "reuse"; offer: ReuseOffer }
  | { kind: "book" };

function usable(booking: SandboxBooking, now: number): boolean {
  return (
    booking.status === "active" &&
    booking.workCutoffAt !== null &&
    now < booking.workCutoffAt &&
    booking.operation?.status !== "pending" &&
    !booking.operation?.cleanupPending
  );
}

function available(row: SandboxSummary, now: number): boolean {
  return (
    !row.frozen &&
    row.failureCode === null &&
    row.guestConfigured !== false &&
    row.booking?.sandboxId === row.id &&
    usable(row.booking, now)
  );
}

function samePayer(left: Payer, right: Payer): boolean {
  return left.kind === right.kind && left.id === right.id;
}

export function assignedBooking(
  row: SandboxSummary,
  bookings: readonly SandboxBooking[],
) {
  return bookings.find(
    (booking) =>
      booking.sandboxId === row.id &&
      booking.region === row.region &&
      booking.status === "active",
  );
}

function earliestOffer(
  bookings: readonly SandboxBooking[],
  offers: readonly SandboxTermOffer[],
  payer: Payer,
  now: number,
): ReuseOffer | null | undefined {
  const current = new Map(
    offers
      .filter(
        (offer): offer is ReuseOffer =>
          offer.kind === "reuse" && samePayer(offer.payer, payer),
      )
      .map((offer) => [offer.bookingId, offer]),
  );
  // A release can land between the two GETs. A new offer with no
  // corresponding empty booking is just as inconclusive as the reverse.
  for (const offer of current.values()) {
    if (
      !bookings.some(
        (booking) =>
          booking.bookingId === offer.bookingId &&
          booking.sandboxId === null &&
          booking.generation === offer.generation &&
          samePayer(booking.payer, payer),
      )
    )
      return undefined;
  }
  let best: ReuseOffer | null = null;
  let withoutMatch: null | undefined = null;
  let cutoff = Infinity;
  for (const booking of bookings) {
    if (
      booking.sandboxId !== null ||
      !samePayer(booking.payer, payer) ||
      !usable(booking, now)
    )
      continue;
    const offer =
      booking.operation?.retryOffer ?? current.get(booking.bookingId);
    if (!offer) {
      // One booking can be ineligible for reuse while another is offered.
      withoutMatch = undefined;
      continue;
    }
    if (
      offer.generation !== booking.generation ||
      !samePayer(offer.payer, payer) ||
      offer.bookingId !== booking.bookingId
    )
      return undefined; // A mismatched snapshot cannot establish that a purchase is needed.
    if (booking.workCutoffAt !== null && booking.workCutoffAt < cutoff) {
      best = offer;
      cutoff = booking.workCutoffAt;
    }
  }
  return best ?? withoutMatch;
}

/** Choose only the destination of the button. Both sheet paths need confirmation. */
export function macSetupTarget(input: {
  environmentId: string;
  payer: Payer;
  list: SandboxListResponse;
  offers: readonly SandboxTermOffer[] | undefined;
  now: number;
}): MacSetupTarget | null {
  const { list, environmentId, now, payer, offers } = input;
  const rows = sortSandboxRows(
    list.sandboxes.filter(
      (row) =>
        row.environmentId === environmentId &&
        row.os === "macos" &&
        row.booking !== undefined &&
        samePayer(row.booking.payer, payer) &&
        row.kind === "agent" &&
        !row.setupBuild &&
        row.destroyedAt === null,
    ),
  );
  const awake = rows.find(
    (row) =>
      row.state === "awake" &&
      row.guestConfigured === true &&
      available(row, now),
  );
  if (awake) return { kind: "sandbox", name: awake.displayName, row: awake };
  const stopped = rows.find(
    (row) => row.state === "stopped" && available(row, now),
  );
  if (stopped)
    return { kind: "sandbox", name: stopped.displayName, row: stopped };
  // Older readers cannot distinguish missing bookings from an empty list.
  if (!list.bookings || !offers) return null;
  const offer = earliestOffer(list.bookings, offers, payer, now);
  if (offer === undefined) return null;
  return offer ? { kind: "reuse", offer } : { kind: "book" };
}

/** The composer uses the booking on the current row, including after renewal. */
export function macSetupChipLabel(
  row: Pick<SandboxSummary, "displayName" | "booking">,
): string | null {
  const { booking, displayName } = row;
  if (!booking || booking.paidUntil === null) return null;
  const formatted = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(booking.paidUntil);
  const model =
    /^m\d+(?=-|$)/iu.exec(booking.model)?.[0].toUpperCase() ?? booking.model;
  return `${displayName} · macOS · ${model} · booked until ${formatted}`;
}
