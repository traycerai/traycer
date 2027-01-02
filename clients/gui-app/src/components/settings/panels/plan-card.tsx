/**
 * Settings ▸ Billing: the plan, next bill and payment state of the picked
 * account. It loads, fails and retries alone: the credits above never wait
 * for it. The server works out every amount, date and permission.
 */
import type {
  BillingPlan,
  BillingPlanResponse,
} from "@traycer/protocol/auth/billing-plan";
import { useId, type ReactNode } from "react";
import { useRereadEnvironmentList } from "@/components/settings/environment/use-listed-team";
import {
  BillingCard,
  BillingCardLoading,
  BillingLink,
} from "@/components/settings/panels/billing-card";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import {
  accountCreditLine,
  nextBillLine,
  noCardLine,
  PLAN_CARD,
  planChangeLine,
  planEndLine,
  planPrice,
  seatsAndDiscountLine,
} from "@/components/settings/panels/plan-card-words";
import type { BillingAccount } from "@/components/settings/panels/use-billing-credits";
import type { PlanView } from "@/components/settings/panels/use-plan-card";
import { Button } from "@/components/ui/button";
import {
  useAuthOpenBillingPortal,
  type BillingPortalOutcome,
  type BillingPortalPage,
} from "@/hooks/auth/use-open-billing-portal-mutation";
import { resolvePlatformBillingUrl } from "@/lib/auth/platform-base-url";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { useOpenLink } from "@/lib/links/open-link";
import { showsPlans } from "@/lib/buying/buying-offer";
import { useRunnerHost } from "@/providers/use-runner-host";

/** Mount it by its state's `key`. */
export function PlanCard(props: {
  readonly view: PlanView;
  readonly account: BillingAccount;
  readonly onReread: () => void;
}): ReactNode {
  const { view, account, onReread } = props;
  const rereadList = useRereadEnvironmentList();
  const { open, portal } = useAuthOpenBillingPortal({
    account: account.id,
    // The answer can be newer than the role the environment list has.
    allowed:
      view.kind === "ready"
        ? view.answer.role !== "member"
        : view.kind !== "no-access",
    onNoAccess: onReread,
  });
  if (view.kind === "loading") {
    return (
      <BillingCardLoading testId="plan-loading">
        {PLAN_CARD.loading}
      </BillingCardLoading>
    );
  }
  if (view.kind !== "ready") {
    return (
      <BillingCard testId="plan-error" labelledBy={undefined}>
        <PlanProblem
          problem={
            view.kind === "no-access" && account.teamName !== null
              ? CREDITS_PAGE.noAccess(account.teamName)
              : PLAN_CARD.readFailed
          }
          onRetry={() => {
            onReread();
            // The list still names a team that the server says is not theirs.
            if (view.kind === "no-access") void rereadList();
          }}
        />
      </BillingCard>
    );
  }
  return (
    <ReadyPlan
      answer={view.answer}
      account={account}
      onReread={onReread}
      onOpen={open}
      asking={portal.isPending ? portal.variables.page : null}
      openProblem={openProblem(portal.data, portal.variables?.page)}
    />
  );
}

/** What a press that opened no page says. */
function openProblem(
  outcome: BillingPortalOutcome | undefined,
  page: BillingPortalPage | undefined,
): string | null {
  switch (outcome) {
    case undefined:
    case "opened":
    case "left":
      return null;
    case "nothing-yet":
      return page === "invoices"
        ? PLAN_CARD.noInvoices
        : PLAN_CARD.noPaymentDetails;
    case "no-access":
    case "unauthorized":
    case "network-error":
      return PLAN_CARD.openFailed;
  }
}

function PlanProblem(props: {
  readonly problem: string;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <p
      role="status"
      className="flex flex-wrap items-baseline gap-x-1 text-ui-sm text-muted-foreground"
    >
      {props.problem}
      <Button
        type="button"
        variant="link"
        size="inline"
        onClick={props.onRetry}
      >
        Retry
      </Button>
    </p>
  );
}

interface StripePages {
  readonly onOpen: (page: BillingPortalPage) => void;
  /** The page being asked for; every link to Stripe waits on it. */
  readonly asking: BillingPortalPage | null;
}

function ReadyPlan(props: {
  readonly answer: BillingPlanResponse;
  readonly account: BillingAccount;
  readonly onReread: () => void;
  readonly onOpen: StripePages["onOpen"];
  readonly asking: StripePages["asking"];
  readonly openProblem: string | null;
}): ReactNode {
  const { answer, account, asking } = props;
  const headingId = useId();
  const installedApp = !showsPlans();
  // The installed app names no price and links to no place to pay.
  const stripe =
    answer.role === "member" || installedApp
      ? null
      : { onOpen: props.onOpen, asking };
  return (
    <BillingCard testId="plan-card" labelledBy={headingId}>
      {answer.plan.kind === "current" &&
      answer.plan.state === "payment-failed" ? (
        <PaymentFailed
          role={answer.role}
          installedApp={installedApp}
          stripe={stripe}
        />
      ) : null}
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id={headingId} className="text-ui-sm font-medium text-foreground">
          {PLAN_CARD.title}
        </h2>
        <PlanName plan={answer.plan} installedApp={installedApp} />
        {installedApp ? null : <PlanLine text={seatsAndDiscountLine(answer)} />}
        <PlanLine
          text={
            answer.plan.kind === "current" ? planEndLine(answer.plan) : null
          }
        />
        {answer.next?.kind === "unknown" ? (
          <PlanProblem
            problem={PLAN_CARD.nextUnknown}
            onRetry={props.onReread}
          />
        ) : (
          <PlanLine text={nextBillLine(answer, installedApp)} />
        )}
        {installedApp ? null : (
          <>
            <PlanLine text={planChangeLine(answer)} />
            <PlanLine text={accountCreditLine(answer)} />
            <PlanLine text={noCardLine(answer)} />
          </>
        )}
      </div>
      {stripe === null ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <ManagePlanLink plan={answer.plan} account={account} />
          <StripeLink
            label={PLAN_CARD.invoices}
            page="invoices"
            size="inline-xs"
            stripe={stripe}
          />
          <StripeLink
            label={PLAN_CARD.paymentDetails}
            page="payment"
            size="inline-xs"
            stripe={stripe}
          />
        </div>
      )}
      {stripe === null || props.openProblem === null ? null : (
        <p role="status" className="w-full text-ui-sm text-muted-foreground">
          {props.openProblem}
        </p>
      )}
    </BillingCard>
  );
}

function PlanLine(props: { readonly text: string | null }): ReactNode {
  return props.text === null ? null : (
    <p className="text-ui-sm text-muted-foreground wrap-anywhere">
      {props.text}
    </p>
  );
}

/** What the plan is called, and what one period of it costs. */
function PlanName(props: {
  readonly plan: BillingPlan;
  readonly installedApp: boolean;
}): ReactNode {
  const { plan, installedApp } = props;
  if (plan.kind === "hidden") return <PlanLine text={PLAN_CARD.hidden} />;
  const price = plan.kind === "none" || installedApp ? null : planPrice(plan);
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-ui-sm text-muted-foreground">
      <span className="min-w-0 text-title-md font-semibold text-foreground wrap-anywhere">
        {plan.kind === "none" ? PLAN_CARD.free : plan.name}
      </span>
      {price === null ? null : <span className="tabular-nums">{price}</span>}
    </p>
  );
}

function PaymentFailed(props: {
  readonly role: BillingPlanResponse["role"];
  readonly installedApp: boolean;
  readonly stripe: StripePages | null;
}): ReactNode {
  const { stripe } = props;
  return (
    <p
      role="status"
      className="flex w-full flex-wrap items-baseline gap-x-2 gap-y-1 text-ui-sm text-warning-foreground"
    >
      {paymentFailedText(props.role, props.installedApp)}
      {stripe === null ? null : (
        <StripeLink
          label={PLAN_CARD.updatePayment}
          page="payment"
          size="inline"
          stripe={stripe}
        />
      )}
    </p>
  );
}

/** The installed app can't fix it, so it gives the person no such task. */
function paymentFailedText(
  role: BillingPlanResponse["role"],
  installedApp: boolean,
): string {
  if (role === "member") return PLAN_CARD.paymentFailedMember;
  return installedApp ? PLAN_CARD.paymentFailed : PLAN_CARD.paymentFailedFix;
}

function StripeLink(props: {
  readonly label: string;
  readonly page: BillingPortalPage;
  readonly size: "inline" | "inline-xs";
  readonly stripe: StripePages;
}): ReactNode {
  const { label, page, size, stripe } = props;
  return (
    <BillingLink
      label={label}
      testId={undefined}
      size={size}
      busy={stripe.asking === page}
      disabled={stripe.asking !== null}
      onClick={() => stripe.onOpen(page)}
    />
  );
}

/**
 * The website's Billing page of the account, where a plan is changed. A person
 * without a plan has nothing to manage there, and a hidden plan offers none.
 */
function ManagePlanLink(props: {
  readonly plan: BillingPlan;
  readonly account: BillingAccount;
}): ReactNode {
  const { plan, account } = props;
  const { payer, slug } = account;
  const { signInUrl } = useRunnerHost();
  const openLink = useOpenLink();
  const offered =
    payer.type === "PERSONAL"
      ? plan.kind === "current"
      : plan.kind !== "hidden" && slug !== null;
  if (!offered) return null;
  const url = resolvePlatformBillingUrl(
    signInUrl,
    payer,
    payer.type === "TEAM" && slug !== null
      ? [{ teamId: payer.teamId, slug }]
      : [],
  );
  return (
    <BillingLink
      label={PLAN_CARD.managePlan}
      testId={undefined}
      size="inline-xs"
      busy={false}
      disabled={false}
      onClick={(event) =>
        void openLink(url, "account", event).catch(ignoreError)
      }
    />
  );
}
