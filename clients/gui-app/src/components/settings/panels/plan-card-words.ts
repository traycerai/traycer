/** The words of Billing's Plan card, each line from what the server answered. */
import type {
  BillingDiscount,
  BillingInterval,
  BillingMoney,
  BillingPlanResponse,
  BillingSeats,
  CurrentBillingPlan,
} from "@traycer/protocol/auth/billing-plan";

export const PLAN_CARD = {
  title: "Plan",
  loading: "Loading plan…",
  readFailed: "Couldn't read this plan.",
  free: "Free",
  hidden: "This plan can't be shown here. Contact support.",
  paymentFailed: "The last payment failed.",
  paymentFailedFix:
    "The last payment failed. Update the card or pay the open invoice.",
  paymentFailedMember: "The last payment failed. An admin has to fix it.",
  updatePayment: "Update payment",
  nextUnknown: "Couldn't read the next bill.",
  noCard: "No saved card.",
  managePlan: "Manage plan",
  invoices: "Invoices",
  paymentDetails: "Payment details",
  noInvoices: "No invoices yet.",
  noPaymentDetails: "No payment details yet.",
  openFailed: "Couldn't open this page. Try again.",
} as const;

const BILLED: Record<BillingInterval, string> = {
  day: "daily",
  week: "weekly",
  month: "monthly",
  year: "yearly",
};

// "14 Jan 2027", in the reader's own language and time zone.
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function day(at: string): string {
  return dayFormat.format(Date.parse(at));
}

/** As `formatUsd` writes dollars, in the currency of the bill. */
function money({ cents, currency }: BillingMoney): string {
  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(cents / 10 ** digits);
}

function count(amount: number, unit: string): string {
  return `${String(amount)} ${unit}${amount === 1 ? "" : "s"}`;
}

/** "$24.00 per month" */
export function planPrice(plan: CurrentBillingPlan): string | null {
  if (plan.total === null) return null;
  const total = money(plan.total);
  return plan.interval === null ? total : `${total} per ${plan.interval}`;
}

/** "3 seats, 2 empty · 20% off" */
export function seatsAndDiscountLine(
  answer: BillingPlanResponse,
): string | null {
  const parts = [
    answer.seats === null ? null : seatsText(answer.seats),
    answer.plan.kind === "current" && answer.plan.discount !== null
      ? discountText(answer.plan.discount)
      : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

function seatsText({ members, empty, billed }: BillingSeats): string | null {
  if (billed === null) return null;
  const seats = count(billed, "seat");
  const unused = empty > 0 ? `, ${String(empty)} empty` : "";
  // What is paid for can differ from who is there, for a while.
  return billed === members + empty
    ? `${seats}${unused}`
    : `${seats} paid for, ${count(members, "member")}${unused}`;
}

function discountText(discount: BillingDiscount): string {
  return `${discountSize(discount)} off`;
}

/** "20%", "$5.00" */
function discountSize(discount: BillingDiscount): string {
  return discount.kind === "percent"
    ? `${String(discount.percentOff)}%`
    : money(discount.amountOff);
}

/** When the plan or its trial ends. */
export function planEndLine(plan: CurrentBillingPlan): string | null {
  if (plan.endsAt !== null) return `Ends ${day(plan.endsAt)}`;
  return plan.trialEndsAt === null
    ? null
    : `Trial ends ${day(plan.trialEndsAt)}`;
}

/** "Next bill 1 Feb 2027, $19.00 with 20% off, after $5.00 account credit" */
export function nextBillLine(
  { plan, next }: BillingPlanResponse,
  installedApp: boolean,
): string | null {
  if (next === null || next.kind === "unknown") return null;
  const date = `Next bill ${day(next.at)}`;
  if (installedApp) return date;
  const why = [
    plan.kind === "current"
      ? discountChange(plan.discount, next.discount)
      : null,
    next.accountCredit === null
      ? null
      : `after ${money(next.accountCredit)} account credit`,
  ].filter((reason) => reason !== null);
  const due = `${date}, ${money(next.amountDue)}`;
  return why.length === 0 ? due : `${due} ${why.join(", ")}`;
}

/**
 * Says it of this bill alone: the server does not say how long a new discount
 * lasts.
 */
function discountChange(
  now: BillingDiscount | null,
  next: BillingDiscount | null,
): string | null {
  if (next === null)
    return now === null ? null : `without the ${discountSize(now)} discount`;
  return now !== null && discountSize(now) === discountSize(next)
    ? null
    : `with ${discountText(next)}`;
}

/** What a planned change makes different, from the day of the next bill. */
export function planChangeLine({
  plan,
  seats,
  next,
}: BillingPlanResponse): string | null {
  if (plan.kind !== "current" || next?.kind !== "change") return null;
  const changes = [
    next.planName === null || next.planName === plan.name
      ? null
      : next.planName,
    next.seats === null || next.seats === seats?.billed
      ? null
      : count(next.seats, "seat"),
    next.interval === null || next.interval === plan.interval
      ? null
      : `${BILLED[next.interval]} billing`,
  ].filter((change) => change !== null);
  return changes.length === 0
    ? null
    : `Changes that day to ${changes.join(", ")}`;
}

/** Said to be for bills, so that it never reads as Traycer credits. */
export function accountCreditLine({
  accountCredit,
  next,
}: BillingPlanResponse): string | null {
  if (accountCredit === null) return null;
  const inNextBill =
    next !== null &&
    next.kind !== "unknown" &&
    next.accountCredit?.cents === accountCredit.cents;
  return inNextBill
    ? null
    : `${money(accountCredit)} account credit for future bills`;
}

/** Only where a bill is coming that a card would have to pay. */
export function noCardLine({
  plan,
  next,
  card,
}: BillingPlanResponse): string | null {
  const willBill =
    plan.kind === "current" &&
    next !== null &&
    (next.kind === "unknown" || next.amountDue.cents > 0);
  return willBill && card?.onFile === false ? PLAN_CARD.noCard : null;
}
