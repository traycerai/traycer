/**
 * Settings ▸ Billing: what the account of the picked environment has left
 * (`CreditLeftView`, or the verified balance when the server does not say),
 * the billing link of the same account and its plan. Offers stay personal.
 */
import { UnresolvedEnvironmentPage } from "@/components/settings/environment/unresolved-environment-page";
import {
  useBillingCredits,
  type BillingView,
} from "@/components/settings/panels/use-billing-credits";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import type {
  AuthenticatedUser,
  AuthenticatedUserCampaignCredit,
} from "@traycer/protocol/auth";
import { offerIdOf } from "@traycer/protocol/auth/credit-left";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";
import { formatDistanceStrict } from "date-fns";
import { Info, Timer } from "lucide-react";
import { useId, type ReactNode } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  BillingCard,
  BillingCardLoading,
  BillingLink,
} from "@/components/settings/panels/billing-card";
import { PlanCard } from "@/components/settings/panels/plan-card";
import {
  usePlanCard,
  type BillingPlanCard,
} from "@/components/settings/panels/use-plan-card";
import { CreditLeftView } from "@/components/settings/panels/credit-left-views";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { CreditsFigure } from "@/hooks/sandboxes/use-payer-credits";
import { useAuthClaimCreditOffer } from "@/hooks/auth/use-claim-credit-offer-mutation";
import { useAuthListCreditOffers } from "@/hooks/auth/use-credit-offers-query";
import { useCreditsWithOffers } from "@/hooks/auth/use-credits-with-offers";
import {
  addCreditsUrl,
  resolvePlatformBillingUrl,
} from "@/lib/auth/platform-base-url";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useRefreshCreditsOnTraycerTurn } from "@/hooks/auth/use-refresh-credits-on-traycer-turn";
import {
  formatCreditAmount,
  offerName,
  selectCreditLeft,
} from "@/lib/auth/traycer-subscription-content";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import { CreditRemedy } from "@/components/buying/credit-remedy";
import { useOpenBillingPage } from "@/hooks/buying/use-buying-offer";
import { showsPlans } from "@/lib/buying/buying-offer";
import { useSampledNow } from "@/lib/relative-time";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { accountBalanceMc } from "@/lib/sandboxes/sandbox-balance";

const MC_PER_CREDIT = 1000;

const NO_OFFERS: ReadonlyArray<AuthenticatedUserCampaignCredit> = [];
const NO_LISTED_OFFERS: ReadonlyArray<CreditOffer> = [];
const NO_OFFER_ROWS: ReadonlyArray<OfferRow> = [];

/**
 * One row of the offers section: an offer the user holds, or one still open
 * to claim (or every seat of which is taken).
 */
type OfferRow =
  | {
      readonly kind: "claimed";
      readonly offer: AuthenticatedUserCampaignCredit;
      /** What is left of it is in the lines above, so the row does not repeat it. */
      readonly amountShownAbove: boolean;
    }
  | { readonly kind: "claimable"; readonly offer: CreditOffer };

/**
 * The user record's claimed offers, then each listed offer the record does
 * not already carry. A listed `active` offer is one the record has not caught
 * up with yet (a claim just made, or one credit-service has not applied), so
 * it shows as claimed rather than back as "Claim". A revoked one never shows,
 * whatever the record still says.
 */
function offerRows(
  user: AuthenticatedUser,
  listed: ReadonlyArray<CreditOffer>,
  claimable: boolean,
): ReadonlyArray<OfferRow> {
  const revokedIds = new Set(
    listed
      .filter((offer) => offer.claim === "revoked")
      .map((offer) => offer.id),
  );
  const claimed = (user.campaignCredits ?? NO_OFFERS).filter(
    (offer) => !revokedIds.has(offerIdOf(offer)),
  );
  const claimedIds = new Set(claimed.map(offerIdOf));
  const rows: OfferRow[] = claimed.map((offer) => ({
    kind: "claimed",
    offer,
    amountShownAbove: user.creditLeft !== undefined,
  }));
  for (const offer of listed) {
    if (claimedIds.has(offer.id)) continue;
    if (offer.claim === "active") {
      rows.push({
        kind: "claimed",
        amountShownAbove: false,
        offer: {
          campaignId: offer.id,
          name: offer.name,
          description: offer.description,
          grantCredits: offer.grantCredits,
          remainingCredits: offer.remainingCredits ?? offer.grantCredits,
          endsAt: offer.endsAt,
        },
      });
    } else if (
      claimable &&
      (offer.claim === "none" || offer.claim === "sold_out")
    ) {
      rows.push({ kind: "claimable", offer });
    }
  }
  return rows;
}

// An offer's exact end, in the viewer's own time zone, for the hover on "left".
const offerEndFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function CreditsSettingsPanel(): ReactNode {
  const billing = useBillingCredits();
  const { roster, bundle, view } = billing;
  useRefreshCreditsOnTraycerTurn();
  const installedApp = !showsPlans();
  const user = roster.data ?? null;
  // The verified payer, not the figure: a later user read that fails takes the
  // figure away, and the reads for the claimed offers go on and bring it back.
  const personal =
    billing.isPersonal &&
    view.kind !== "loading" &&
    bundle.data?.payer.type === "PERSONAL";
  const offersQuery = useAuthListCreditOffers(personal);
  const claim = useAuthClaimCreditOffer();
  // A failed read keeps the last list, for what it says of the claimed offers.
  const listed = personal
    ? (offersQuery.data ?? NO_LISTED_OFFERS)
    : NO_LISTED_OFFERS;
  const plan = usePlanCard(billing.account);
  const updating = useCreditsWithOffers({
    user,
    offers: listed,
    offersReadAt: personal ? offersQuery.dataUpdatedAt : 0,
    refetchUser: roster.refetch,
  });

  if (view.kind === "unresolved") return <UnresolvedEnvironmentPage />;
  return (
    <SettingsPanelShell
      title={CREDITS_PAGE.label}
      description={CREDITS_PAGE.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
      headerAction={
        <RefreshIconButton
          onRefresh={async () => {
            await Promise.all([
              billing.refresh(),
              personal ? offersQuery.refetch() : null,
              plan.reread(),
            ]);
          }}
          label="Refresh"
          refreshing={
            billing.isFetching ||
            plan.isFetching ||
            (personal && offersQuery.isFetching)
          }
        />
      }
    >
      {billing.localHostName === null ? null : (
        <p
          className="mb-4 text-ui-sm text-muted-foreground wrap-anywhere"
          data-testid="credits-local-account"
        >
          {CREDITS_PAGE.localAccount(billing.localHostName)}
        </p>
      )}
      <CreditsBody
        view={view}
        problem={billing.problem}
        onRetry={() => void billing.refresh()}
        user={user}
        updating={updating}
        offers={
          personal && user !== null
            ? offerRows(user, listed, !offersQuery.isError)
            : NO_OFFER_ROWS
        }
        claimingId={claim.isPending ? claim.variables : null}
        onClaim={(campaignId) => claim.mutate(campaignId)}
        installedApp={installedApp}
        plan={plan}
      />
    </SettingsPanelShell>
  );
}

/** What the page says of an account, once there is one to name. */
type ShownBilling = Exclude<BillingView, { readonly kind: "unresolved" }>;

function CreditsBody(props: {
  readonly view: ShownBilling;
  /** What the page says in place of an amount it can't show. */
  readonly problem: string;
  readonly onRetry: () => void;
  readonly user: AuthenticatedUser | null;
  readonly updating: boolean;
  readonly offers: ReadonlyArray<OfferRow>;
  /** The offer a claim is in flight for; every Claim waits on it. */
  readonly claimingId: string | null;
  readonly onClaim: (campaignId: string) => void;
  readonly installedApp: boolean;
  readonly plan: BillingPlanCard;
}): ReactNode {
  const { view, plan } = props;
  if (view.kind === "loading" && plan.card === null) {
    return (
      <SettingsPageLoading testId="credits-loading">
        {CREDITS_PAGE.loading}
      </SettingsPageLoading>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <CreditsCard {...props} />
      {plan.card === null ? null : (
        <PlanCard
          key={plan.card.key}
          view={plan.card.view}
          account={plan.card.account}
          onReread={() => void plan.reread()}
        />
      )}
      {view.kind === "ready" ? (
        <CreditOffers
          offers={props.offers}
          claimingId={props.claimingId}
          onClaim={props.onClaim}
          installedApp={props.installedApp}
        />
      ) : null}
    </div>
  );
}

function CreditsCard(props: {
  readonly view: ShownBilling;
  readonly problem: string;
  readonly onRetry: () => void;
  readonly user: AuthenticatedUser | null;
  readonly updating: boolean;
  readonly installedApp: boolean;
}): ReactNode {
  const { view } = props;
  if (view.kind === "loading") {
    return (
      <BillingCardLoading testId="credits-loading">
        {CREDITS_PAGE.loading}
      </BillingCardLoading>
    );
  }
  const problem = (
    <CreditsProblem
      problem={props.problem}
      onRetry={props.onRetry}
      reportable={view.kind !== "no-access"}
    />
  );
  if (view.kind !== "ready") return problem;
  return (
    <BillingCard testId="credits-ready" labelledBy={undefined}>
      <CreditsBalance
        user={props.user}
        figure={view.figure}
        updating={props.updating}
        installedApp={props.installedApp}
      />
      {view.sharedUnread ? (
        <div className="w-full border-t border-border/60 pt-3">{problem}</div>
      ) : null}
      {view.sharedUnread ? null : <BillingButton figure={view.figure} />}
    </BillingCard>
  );
}

/** What could not be shown, and the way to try it again. */
function CreditsProblem(props: {
  readonly problem: string;
  readonly onRetry: () => void;
  readonly reportable: boolean;
}): ReactNode {
  return (
    <div
      role="status"
      className="flex flex-wrap items-baseline gap-x-1 text-ui-sm text-muted-foreground"
      data-testid="credits-error"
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
      {props.reportable ? (
        <ReportIssueAction
          context={createReportIssueContext({
            title: "Couldn't read your credits",
            message: null,
            code: null,
            source: CREDITS_PAGE.label,
          })}
          presentation="link"
          className="ml-1"
        />
      ) : null}
    </div>
  );
}

/** What the paying account has left, or its balance when the server does not say. */
function CreditsBalance(props: {
  readonly user: AuthenticatedUser | null;
  readonly figure: CreditsFigure;
  readonly updating: boolean;
  readonly installedApp: boolean;
}): ReactNode {
  const { user, figure, installedApp } = props;
  const creditLeft = selectCreditLeft(user, figure.payer);
  if (creditLeft !== null) {
    return (
      <CreditLeftView
        account={creditLeft}
        personalTitle={CREDITS_PAGE.personalCreditLeft}
        updating={props.updating}
      />
    );
  }
  // The personal figure counts the offers that pay for sandboxes; here each
  // offer's credit is in its own row below.
  const balanceMc =
    figure.payer.type === "PERSONAL"
      ? (accountBalanceMc(user) ?? 0)
      : figure.remainingMc;
  return (
    <p
      className="min-w-0 text-title-md font-semibold tabular-nums text-foreground wrap-anywhere"
      data-testid="credits-remaining"
    >
      {CREDITS_PAGE.accountRemaining(
        figure.name,
        formatCreditAmount(balanceMc / MC_PER_CREDIT, installedApp),
      )}
    </p>
  );
}

/**
 * Offers that have not ended: the claimed ones, with what is left unless the
 * lines above already say it, then the ones still open to claim.
 */
function CreditOffers(props: {
  readonly offers: ReadonlyArray<OfferRow>;
  readonly claimingId: string | null;
  readonly onClaim: (campaignId: string) => void;
  readonly installedApp: boolean;
}): ReactNode {
  const headingId = useId();
  // The auth user does not poll, so an offer that ends while the panel is open
  // leaves on the shared minute clock rather than on the next refresh.
  const now = useSampledNow();
  const live = props.offers.filter((row) => Date.parse(row.offer.endsAt) > now);
  if (live.length === 0) return null;
  return (
    // A container, so a narrow pane (the phone, a slim modal) moves the time
    // under the offer's name instead of squeezing the name into a sliver.
    <section
      aria-labelledby={headingId}
      className="@container"
      data-testid="credits-offers"
    >
      <div className="mb-1.5 flex items-center gap-0.5 px-1">
        <h2
          id={headingId}
          className="font-semibold text-ui-xs text-muted-foreground"
        >
          {CREDITS_PAGE.offersTitle}
        </h2>
        {/* A popover, not a tooltip: it opens on tap, so the phone can read
            the terms too. */}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-xs"
              aria-label={CREDITS_PAGE.offersAbout}
              data-testid="credits-offers-about"
            >
              <Info aria-hidden className="size-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" aria-label={CREDITS_PAGE.offersAbout}>
            <p>{CREDITS_PAGE.offersTerms}</p>
          </PopoverContent>
        </Popover>
      </div>
      {/* Subgrid rows: the figure column is as wide as the widest figure, so
          every row's name starts at the same edge. */}
      <ul className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 divide-y divide-border/60 rounded-lg border border-border/60 bg-card/40 px-5 @md:grid-cols-[auto_minmax(0,1fr)_auto]">
        {live.map((row) =>
          row.kind === "claimed" ? (
            <CreditOfferRow
              key={row.offer.campaignId}
              offer={row.offer}
              amountShownAbove={row.amountShownAbove}
              installedApp={props.installedApp}
            />
          ) : (
            <ClaimableOfferRow
              key={row.offer.id}
              offer={row.offer}
              claimingId={props.claimingId}
              onClaim={props.onClaim}
              installedApp={props.installedApp}
            />
          ),
        )}
      </ul>
    </section>
  );
}

/**
 * An offer not yet claimed: its grant, and Claim, or a disabled "Sold out"
 * once every seat is taken.
 */
function ClaimableOfferRow(props: {
  readonly offer: CreditOffer;
  readonly claimingId: string | null;
  readonly onClaim: (campaignId: string) => void;
  readonly installedApp: boolean;
}): ReactNode {
  const { offer, installedApp } = props;
  const soldOut = offer.claim === "sold_out";
  return (
    <li
      className="col-span-full grid grid-cols-subgrid items-center gap-y-2 py-4"
      data-testid="credits-offer-row"
    >
      <div className="row-span-2 self-start @md:row-span-1 @md:self-center">
        <p
          className={cn(
            "text-title-sm font-semibold tabular-nums",
            soldOut ? "text-muted-foreground" : "text-foreground",
          )}
          data-testid="credits-offer-remaining"
        >
          {formatCreditAmount(offer.grantCredits, installedApp)}
        </p>
      </div>
      <OfferText offer={offer} installedApp={installedApp} />
      <div className="col-start-2 flex flex-wrap items-center gap-3 @md:col-start-3 @md:justify-self-end">
        <CreditOfferTimeLeft endsAt={offer.endsAt} />
        <Button
          type="button"
          size="sm"
          variant={soldOut ? "secondary" : "default"}
          disabled={soldOut || props.claimingId !== null}
          onClick={() => props.onClaim(offer.id)}
          data-testid="credits-offer-claim"
        >
          {props.claimingId === offer.id ? <MutedAgentSpinner /> : null}
          {soldOut ? CREDITS_PAGE.offerSoldOut : CREDITS_PAGE.offerClaim}
        </Button>
      </div>
    </li>
  );
}

/**
 * What the offer is, in its own words. Its description is free text that may
 * tell the person to buy, so the installed app leaves it out.
 */
function OfferText(props: {
  readonly offer: Pick<CreditOffer, "name" | "description">;
  readonly installedApp: boolean;
}): ReactNode {
  const { offer, installedApp } = props;
  const description = installedApp ? null : offer.description;
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="text-ui-sm font-medium text-foreground">
        {offerName(offer.name, installedApp) ?? CREDITS_PAGE.offerUnnamed}
      </p>
      {description === null ? null : (
        <p className="text-ui-xs text-muted-foreground">{description}</p>
      )}
    </div>
  );
}

function CreditOfferRow(props: {
  readonly offer: AuthenticatedUserCampaignCredit;
  readonly amountShownAbove: boolean;
  readonly installedApp: boolean;
}): ReactNode {
  const { offer, amountShownAbove, installedApp } = props;
  const leftPercent =
    offer.grantCredits > 0
      ? Math.max(
          0,
          Math.min(100, (offer.remainingCredits / offer.grantCredits) * 100),
        )
      : 0;
  return (
    <li
      className="col-span-full grid grid-cols-subgrid items-center gap-y-2 py-4"
      data-testid="credits-offer-row"
    >
      <div className="row-span-2 self-start @md:row-span-1 @md:self-center">
        {amountShownAbove ? (
          <Badge variant="success">{CREDITS_PAGE.offerClaimed}</Badge>
        ) : (
          <>
            <p
              className="text-title-sm font-semibold tabular-nums text-foreground"
              data-testid="credits-offer-remaining"
            >
              {formatCreditAmount(offer.remainingCredits, installedApp)}
            </p>
            <p
              className="text-ui-xs tabular-nums text-muted-foreground"
              data-testid="credits-offer-grant"
            >
              {CREDITS_PAGE.offerGrant(
                formatCreditAmount(offer.grantCredits, installedApp),
              )}
            </p>
          </>
        )}
      </div>
      <OfferText offer={offer} installedApp={installedApp} />
      <div className="col-start-2 @md:col-start-3 @md:justify-self-end">
        <CreditOfferTimeLeft endsAt={offer.endsAt} />
      </div>
      {amountShownAbove ? null : (
        // Decoration for the two figures above, which already say it.
        <div
          aria-hidden="true"
          className="col-span-full h-1.5 w-full overflow-hidden rounded-full bg-foreground/8"
        >
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${String(leftPercent)}%` }}
          />
        </div>
      )}
    </li>
  );
}

/** "5 days left", with the exact end on hover or focus. */
function CreditOfferTimeLeft(props: { readonly endsAt: string }): ReactNode {
  const now = useSampledNow();
  const end = Date.parse(props.endsAt);
  return (
    <TooltipWrapper
      label={CREDITS_PAGE.offerEnds(offerEndFormat.format(end))}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {/* A button only so a keyboard can reach it and open the exact end. */}
      <button
        type="button"
        className="inline-flex cursor-help items-center gap-1 whitespace-nowrap rounded-sm text-ui-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        data-testid="credits-offer-time-left"
      >
        <Timer aria-hidden className="size-3.5" />
        <time dateTime={props.endsAt}>
          {CREDITS_PAGE.offerTimeLeft(formatDistanceStrict(end, now))}
        </time>
      </button>
    </TooltipWrapper>
  );
}

function BillingButton(props: { readonly figure: CreditsFigure }): ReactNode {
  const { payer, name, canBuy } = props.figure;
  const { signInUrl } = useRunnerHost();
  const openLink = useOpenLink();
  const openBillingPage = useOpenBillingPage();
  const billingPage = resolvePlatformBillingUrl(
    signInUrl,
    payer,
    payer.type === "TEAM" ? [{ teamId: payer.teamId, slug: name }] : [],
  );
  if (canBuy)
    return (
      <CreditRemedy>
        <BillingLink
          label={CREDITS_PAGE.addCredits}
          testId="credits-add-link"
          size="inline-xs"
          busy={false}
          disabled={false}
          // Only a top-up offers the way back to the waiting composer.
          onClick={(event) =>
            openBillingPage(addCreditsUrl(billingPage), event)
          }
        />
      </CreditRemedy>
    );
  if (!showsPlans()) return null;
  return (
    <BillingLink
      label={CREDITS_PAGE.viewTeamBilling}
      testId="credits-add-link"
      size="inline-xs"
      busy={false}
      disabled={false}
      onClick={(event) =>
        void openLink(billingPage, "account", event).catch(ignoreError)
      }
    />
  );
}
