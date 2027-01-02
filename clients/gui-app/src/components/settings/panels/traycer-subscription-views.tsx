/**
 * Presentational, query-free views for the Traycer subscription surface, shared
 * by the Settings › Providers › Traycer card (`traycer-subscription-section.tsx`)
 * and the header rate-limit popover's "Traycer" tab (`rate-limit-popover.tsx`) -
 * the same "one renderer, two surfaces" split `provider-rate-limit-views.tsx`
 * uses for the host-RPC providers, so the card and the popover can never
 * disagree.
 *
 * `TraycerSubscriptionView` shows the credit left on a plan that uses credits,
 * which the caller renders for its own size (`credit-left-views.tsx`). When the
 * server does not say what is left, it shows a consumed/total bar per bucket.
 *
 * One thing this body reads from outside its props: `showsPlans()`, which
 * decides whether credit amounts are denominated in `$` (desktop, browser) or
 * stated as plain consumption (the installed mobile app - see
 * `creditMeterDetail`). Both callers inherit it, which is the point: the phone
 * must not show a price for a subscription it cannot sell, on either surface.
 *
 * The lone exception to "query-free" is `RateLimitView`, which keeps its own
 * `useHostRateLimitUsageQuery` + turn-refresh exactly as before: rendering it
 * only for rate-limit-based plans IS the tier-gate that stops the aperture pull
 * from firing on credit-based plans, so lifting the query to the callers would
 * either break that gate or mount it for every plan.
 */
import type { ReactNode } from "react";
import type { TraycerTeamSubscription } from "@traycer/protocol/auth";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useHostRateLimitUsageQuery } from "@/hooks/host/use-host-rate-limit-usage-query";
import { useRefreshRateLimitUsageOnTraycerTurn } from "@/hooks/host/use-refresh-rate-limit-usage-on-traycer-turn";
import {
  PERSONAL_VALUE,
  TEAM_VALUE_PREFIX,
  creditBreakdown,
  formatArtifactTokens,
  formatCredits,
  formatCreditsPlain,
  formatRechargeRate,
  usesCreditView,
  type CreditBreakdown,
  type TraycerSubscription,
} from "@/lib/auth/traycer-subscription-content";
import { showsPlans } from "@/lib/buying/buying-offer";
import {
  creditUsageSeverity,
  rateLimitWindowFillPercent,
  rateLimitWindowSeverityBarClassName,
  type RateLimitWindowSeverity,
} from "@/lib/rate-limits/window-severity";
import { cn } from "@/lib/utils";

/**
 * The Personal / Team account picker, shared by the Settings card header and the
 * popover's Traycer detail tab. Renders nothing when the user has no teams (the
 * only choice is Personal, so a one-option select is noise) - the caller can
 * always render it unconditionally.
 */
export function TraycerAccountSelect({
  teams,
  value,
  onValueChange,
}: {
  readonly teams: readonly TraycerTeamSubscription[];
  readonly value: string;
  readonly onValueChange: (value: string) => void;
}): ReactNode {
  if (teams.length === 0) return null;
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger size="sm" aria-label="Account" className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={PERSONAL_VALUE}>Personal</SelectItem>
        {teams.map((team) => (
          <SelectItem
            key={team.team.id}
            value={`${TEAM_VALUE_PREFIX}${team.team.id}`}
          >
            {team.team.slug}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function TraycerSubscriptionView({
  subscription,
  accountContext,
  creditLeft,
}: {
  readonly subscription: TraycerSubscription;
  readonly accountContext: AccountContext;
  /** The credit left, drawn for the caller's size; null when the server does not say. */
  readonly creditLeft: ReactNode;
}): ReactNode {
  if (!usesCreditView(subscription)) {
    return (
      <RateLimitView
        subscription={subscription}
        accountContext={accountContext}
      />
    );
  }
  return (
    creditLeft ?? (
      <CreditBreakdownView breakdown={creditBreakdown(subscription)} />
    )
  );
}

// Rate-limit (legacy / v2) plans don't bill credits - they throttle artifact
// generation and refill at a recharge rate. Mirrors the extension's
// `RateLimitBasedPlanUsageDisplay` (recharge rate + artifact bar + bundle bar).
// Live artifact usage comes from aperture via `host.getRateLimitUsage`; when
// aperture is off or has no data (totalTokens === 0) we show "unavailable"
// rather than a 0-left bar (decision 2). Only rendered for rate-limit plans, so
// its `useHostRateLimitUsageQuery` mount is the implicit tier-gate.
function RateLimitView({
  subscription,
  accountContext,
}: {
  readonly subscription: TraycerSubscription;
  readonly accountContext: AccountContext;
}) {
  const usageQuery = useHostRateLimitUsageQuery(accountContext, null);
  useRefreshRateLimitUsageOnTraycerTurn(accountContext);

  const recharge = formatRechargeRate(subscription.rechargeRateSeconds);
  const usage = usageQuery.data ?? null;
  const artifactTotal = usage?.totalTokens ?? 0;
  const artifactConsumed = Math.max(
    0,
    artifactTotal - (usage?.remainingTokens ?? 0),
  );
  const bundle = subscription.bundleSummary;
  const bundleTotal = bundle?.bundleTotal ?? 0;
  const bundleConsumed = Math.max(
    0,
    bundleTotal - (bundle?.bundleRemaining ?? 0),
  );
  return (
    <div className="flex flex-col gap-3">
      <span className="text-ui-sm font-medium text-foreground">Rate limit</span>
      {recharge !== null ? (
        <div className="flex items-center justify-between text-ui-sm">
          <span className="text-muted-foreground">New artifact every</span>
          <span className="font-medium text-foreground">{recharge}</span>
        </div>
      ) : null}
      {artifactTotal > 0 ? (
        <CreditMeterRow
          label="Artifacts"
          consumed={artifactConsumed}
          total={artifactTotal}
          unit="artifacts"
        />
      ) : (
        <p className="text-ui-xs text-muted-foreground">
          Live artifact usage is unavailable.
        </p>
      )}
      {bundleTotal > 0 ? (
        <CreditMeterRow
          label="Bundle"
          consumed={bundleConsumed}
          total={bundleTotal}
          unit="credits"
        />
      ) : null}
    </div>
  );
}

function CreditBreakdownView({
  breakdown,
}: {
  readonly breakdown: CreditBreakdown;
}): ReactNode {
  if (breakdown.totalAvailable <= 0) {
    return (
      <div className="text-ui-sm text-muted-foreground">
        No credit usage to display for this plan.
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {breakdown.planTotal > 0 ? (
        <CreditMeterRow
          label="Plan"
          consumed={breakdown.planConsumed}
          total={breakdown.planTotal}
          unit="credits"
        />
      ) : null}
      {breakdown.bonusTotal > 0 ? (
        <CreditMeterRow
          label="Bonus"
          consumed={breakdown.bonusConsumed}
          total={breakdown.bonusTotal}
          unit="credits"
        />
      ) : null}
      {breakdown.bundleTotal > 0 ? (
        <CreditMeterRow
          label="Bundle"
          consumed={breakdown.bundleConsumed}
          total={breakdown.bundleTotal}
          unit="credits"
        />
      ) : null}
    </div>
  );
}

/**
 * The shared meter-row shell every rate-limit/credit row in the app renders
 * through: a header line (`label` left, a `detail` slot right - a reset line
 * plus percent for windows, a plain amount line for credit/uncapped-usage
 * buckets), then a bar spanning the row's *full* width on its own line below,
 * colored by the caller-provided semantic tone (`window-severity.ts`). Provider
 * windows use the canonical duration-aware classifier; credit/balance meters
 * keep their separate, non-provider semantics.
 *
 * Give each bar a full-width line so labels cannot shift or resize it.
 * Callers supply the percentage, detail and tone.
 *
 * The track fills with `bg-foreground/15` rather than `bg-muted`, and carries
 * no border: several dark theme presets set `--muted` equal to `--popover`,
 * so a plain `bg-muted` track (with or without a border ring) can end up the
 * same color as the popover background and read as "nothing there" (or as an
 * unwanted outline where none was wanted - feedback: "keep the bar design
 * like this [flat, no outline]"). An opacity overlay on `--foreground` is
 * guaranteed to contrast against any background, in every theme, without
 * needing a border to stay visible at 0% fill.
 */
export function MeterRow({
  label,
  usedPercent,
  detail,
  severity,
}: {
  readonly label: string;
  readonly usedPercent: number;
  readonly detail: ReactNode;
  readonly severity: RateLimitWindowSeverity;
}): ReactNode {
  const fillPercent = rateLimitWindowFillPercent(usedPercent);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3 text-ui-sm">
        <span className="text-foreground">{label}</span>
        <span className="text-ui-xs text-muted-foreground/70">{detail}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/15">
        <div
          className={cn(
            "h-full rounded-full transition-all",
            rateLimitWindowSeverityBarClassName(severity),
          )}
          style={{ width: `${fillPercent}%` }}
        />
      </div>
    </div>
  );
}

/**
 * What a meter row is counting. Artifact allowances are not money and read the
 * same on every shell; credits are the ones the currency rule below applies to.
 */
type CreditMeterUnit = "artifacts" | "credits";

/**
 * The amount line beside a bucket's label.
 *
 * Follow installed-app policy (App Store guideline 3.1.1). For credit
 * buckets, show plain credits on installed mobile apps to avoid showing a
 * price. Browsers and narrow desktop windows still show dollars, so use
 * the app flag, never viewport width. The bar already shows the ratio.
 */
function creditMeterDetail(args: {
  readonly consumed: number;
  readonly total: number;
  readonly unit: CreditMeterUnit;
}): string {
  if (args.unit === "artifacts") {
    return `${formatArtifactTokens(args.consumed)} / ${formatArtifactTokens(args.total)}`;
  }
  return showsPlans()
    ? `${formatCredits(args.consumed)} / ${formatCredits(args.total)}`
    : `${formatCreditsPlain(args.consumed)} / ${formatCreditsPlain(args.total)} credits`;
}

/**
 * The row takes a `unit` rather than a formatter so the currency decision
 * lives in one place (`creditMeterDetail`) instead of at every call site,
 * where a new bucket could quietly reintroduce a `$` on the phone.
 */
function CreditMeterRow({
  label,
  consumed,
  total,
  unit,
}: {
  readonly label: string;
  readonly consumed: number;
  readonly total: number;
  readonly unit: CreditMeterUnit;
}): ReactNode {
  const usedPercent = total > 0 ? (consumed / total) * 100 : 0;
  return (
    <MeterRow
      label={label}
      usedPercent={usedPercent}
      detail={creditMeterDetail({ consumed, total, unit })}
      severity={creditUsageSeverity(usedPercent)}
    />
  );
}
