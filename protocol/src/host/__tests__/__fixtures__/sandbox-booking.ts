import { SANDBOX_MAC_ROW_WIRE } from "./sandbox-macos-routes";

// Literal wire examples, independent of the parsers and of live prices.
const payer = { kind: "user", id: "3ee17821-f17f-4002-81ce-139b3acb0130" } as const;
const model = "m6-12c-32g";
const region = "eu-central-prg-1";
const priceRevision = "2027-01-01";

// The older route fixture includes a transport diagnostic outside SandboxSummary.
const { degradedHop: _degradedHop, ...macRow } = SANDBOX_MAC_ROW_WIRE;

export const BOOKED_MAC_ROW = {
  ...macRow,
  region,
  regionLabel: "Prague",
  cpus: 12,
  memoryMb: 32_768,
  diskMb: 120_832,
  createdAt: 1_800_000_000_000,
  lastTransitionAt: 1_800_000_010_000,
  booking: {
    bookingId: "booking-1",
    payer,
    generation: 2,
    status: "active",
    sandboxId: SANDBOX_MAC_ROW_WIRE.id,
    model,
    region,
    termDays: 1,
    priceRevision,
    amountMc: 31_983,
    paidUntil: 1_800_086_400_000,
    workCutoffAt: 1_800_086_100_000,
    autoRenew: true,
    autoRenewChangeUntil: 1_800_085_800_000,
    returns: [],
  },
} as const;

export const EMPTY_BOOKING = {
  bookingId: "booking-2",
  payer,
  generation: 3,
  status: "active",
  sandboxId: null,
  model,
  region,
  termDays: 30,
  priceRevision,
  amountMc: 674_945,
  paidUntil: 1_802_592_000_000,
  workCutoffAt: 1_802_591_700_000,
  autoRenew: false,
  autoRenewChangeUntil: 1_802_591_400_000,
  returns: [],
} as const;

export const TERM_OFFER = {
  kind: "purchase",
  quoteId: "quote-3",
  intent: {
    action: "create",
    clientRequestId: "7ea4b56b-321e-4a48-9d13-2b9503a41dc2",
    environmentId: null,
    createdByTaskId: "task-3",
  },
  imageRevision: "image-prg-1",
  diskMb: 120_832,
  payer: {
    kind: "member",
    userId: payer.id,
    teamId: "b225807a-0ce2-4723-bb60-d81fcc092fb6",
  },
  model,
  region,
  termDays: 1,
  priceRevision,
  amountMc: 31_983,
  prepaid: true,
  expiresAt: 1_800_000_120_000,
} as const;

export const PURCHASE_REQUEST = {
  os: "macos",
  clientRequestId: TERM_OFFER.intent.clientRequestId,
  displayName: "build-mac",
  environmentId: null,
  createdByTaskId: "task-3",
  quote: TERM_OFFER,
  autoRenew: true,
} as const;

export const AGENT_PURCHASE_REQUEST = {
  ...PURCHASE_REQUEST,
  agentId: "chat-3",
} as const;

export const REUSE_REQUEST = {
  os: "macos",
  clientRequestId: "3acb28b5-a421-45a8-a8c8-2d2306b8ffb4",
  displayName: "reuse-mac",
  environmentId: null,
  quote: {
    kind: "reuse",
    bookingId: EMPTY_BOOKING.bookingId,
    generation: EMPTY_BOOKING.generation,
    payer,
  },
} as const;

export const REUSE_OFFER = { ...REUSE_REQUEST.quote, amountMc: 0 } as const;

export const PENDING_BOOKING = {
  operation: {
    status: "pending",
    operationId: "operation-3",
    code: "booking_pending",
    retryable: true,
    kind: "purchase",
    step: "reserving",
    payer,
    clientRequestId: PURCHASE_REQUEST.clientRequestId,
    bookingId: "booking-3",
  },
} as const;

export const BOOKING_LIST = {
  sandboxes: [BOOKED_MAC_ROW],
  bookings: [EMPTY_BOOKING],
} as const;

export const BOOKING_CATALOGUE = {
  providers: [],
  termOffers: [TERM_OFFER, REUSE_OFFER],
} as const;

// Terminal answers are separate histories. Only success names a row and host.
export const COMPLETED_BOOKING = {
  operation: {
    status: "succeeded",
    kind: "purchase",
    code: "sandbox_created",
    retryable: false,
    operationId: "operation-1",
    clientRequestId: "1c10cace-2397-485c-af89-80e5c3dc09bd",
    payer,
    bookingId: BOOKED_MAC_ROW.booking.bookingId,
    sandboxId: BOOKED_MAC_ROW.id,
    hostId: BOOKED_MAC_ROW.hostId,
  },
} as const;

export const LOST_REUSE = {
  operation: {
    status: "failed",
    kind: "reuse",
    code: "booking_taken",
    retryable: false,
    message: "That Mac was just taken.",
    operationId: "operation-4",
    clientRequestId: REUSE_REQUEST.clientRequestId,
    payer,
    bookingId: EMPTY_BOOKING.bookingId,
  },
} as const;

export const FAILED_PURCHASE = {
  operation: {
    status: "failed",
    kind: "purchase",
    code: "reservation_failed",
    retryable: false,
    operationId: "operation-3",
    clientRequestId: PURCHASE_REQUEST.clientRequestId,
    payer,
    bookingId: "booking-3",
    returns: [{
      termId: "term-3",
      capturedMc: 31_983,
      targetMc: 31_983,
      restoredMc: 20_000,
      newCreditsMc: 10_000,
      voidedMc: 0,
      outstandingMc: 1_983,
    }],
  },
} as const;

const failedBooking = {
  ...BOOKED_MAC_ROW.booking,
  bookingId: "booking-3",
  generation: 1,
  status: "failed",
  sandboxId: null,
  paidUntil: null,
  workCutoffAt: null,
  autoRenew: false,
  autoRenewChangeUntil: null,
  returns: FAILED_PURCHASE.operation.returns,
} as const;

// Deleting the funding team closes the remaining obligation to its wallet.
export const VOIDED_PURCHASE = {
  operation: {
    ...FAILED_PURCHASE.operation,
    returns: [{
      ...FAILED_PURCHASE.operation.returns[0],
      voidedMc: 1_983,
      outstandingMc: 0,
    }],
  },
} as const;
export const VOIDED_BOOKING = {
  ...failedBooking,
  returns: VOIDED_PURCHASE.operation.returns,
} as const;

const endingBooking = {
  ...EMPTY_BOOKING,
  bookingId: "booking-5",
  status: "ending",
  autoRenewChangeUntil: null,
} as const;
const endedBooking = {
  ...endingBooking,
  bookingId: "booking-6",
  status: "ended",
  paidUntil: 1_799_000_000_000,
  workCutoffAt: 1_798_999_700_000,
} as const;

export const BOOKING_HISTORY = {
  bookings: [EMPTY_BOOKING, failedBooking, endingBooking, endedBooking],
} as const;

// An authorized second computer has no initiating key and no paid interval yet.
export const PENDING_ORDER = {
  ...failedBooking,
  generation: 0,
  status: "pending",
  returns: [],
  operation: {
    operationId: "operation-3",
    kind: "purchase",
    status: "pending",
    step: "paying",
    cleanupPending: false,
    chargeSettled: false,
    retryOffer: null,
  },
} as const;

export const STARTING_POLL = {
  operation: {
    ...PENDING_ORDER.operation,
    step: "starting",
    code: "booking_pending",
    retryable: true,
    chargeSettled: true,
    payer,
    bookingId: PENDING_ORDER.bookingId,
  },
} as const;

export const FREE_RETRY_BOOKING = {
  ...EMPTY_BOOKING,
  operation: {
    operationId: "operation-2",
    kind: "purchase",
    status: "failed",
    code: "create_failed",
    cleanupPending: false,
    chargeSettled: true,
    retryOffer: REUSE_OFFER,
  },
} as const;

export const BALANCE_REFUSAL = {
  operation: {
    ...FAILED_PURCHASE.operation,
    code: "payment_failed",
    paymentRefusal: "balance",
    returns: [],
    cleanupPending: false,
    chargeSettled: true,
    retryOffer: null,
  },
} as const;
export const LIMIT_REFUSAL = {
  operation: { ...BALANCE_REFUSAL.operation, paymentRefusal: "spend_limit" },
} as const;

// Alternative outcomes for the same order before a charge could be made.
export const STOCK_REFUSAL = {
  operation: { ...BALANCE_REFUSAL.operation, paymentRefusal: "stock" },
} as const;
export const ACCESS_REFUSAL = {
  operation: { ...BALANCE_REFUSAL.operation, paymentRefusal: "access" },
} as const;
export const STOCK_ORDER = {
  ...failedBooking,
  returns: [],
  operation: {
    operationId: "operation-3",
    status: "failed",
    kind: "purchase",
    code: "payment_failed",
    paymentRefusal: "stock",
    chargeSettled: true,
    cleanupPending: false,
    retryOffer: null,
  },
} as const;
export const ACCESS_ORDER = {
  ...STOCK_ORDER,
  operation: { ...STOCK_ORDER.operation, paymentRefusal: "access" },
} as const;

// The revoked campaign's share stays void when the other source is restored.
export const PARTIAL_RETURN = {
  termId: "term-3",
  capturedMc: 100,
  targetMc: 100,
  restoredMc: 0,
  newCreditsMc: 0,
  voidedMc: 40,
  outstandingMc: 60,
} as const;
export const SETTLED_RETURN = {
  ...PARTIAL_RETURN,
  restoredMc: 60,
  outstandingMc: 0,
} as const;
