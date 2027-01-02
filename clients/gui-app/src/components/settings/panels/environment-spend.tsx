import { Bell } from "lucide-react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { environmentLabel } from "@/components/environments/environment-view";
import type { SpendProjection } from "./environment-spend-service";
import { SpendLimit } from "./spend-limit";
import { credits, spendProgress } from "./spend-credits";
import type { SpendScope } from "./use-spend-scope";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const monthDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

function period(date: string) {
  return "Spend since " + monthDay.format(new Date(date)) + " (UTC)";
}

function SpendThreshold({
  spend,
  scope,
}: {
  spend: SpendProjection;
  scope: SpendScope;
}) {
  const { home, totals } = spend;
  const progress = spendProgress(totals.total, totals.limit);
  if (!progress?.warned) return null;
  const hold = scope.group.personal
    ? "New work waits until next month or until the limit is raised."
    : `New work waits until next month or until an ${home.owner} admin raises the limit.`;
  return (
    <section className="grid gap-1 rounded-lg border border-warning/30 bg-warning/10 p-3">
      <strong className="font-medium">
        {home.name}{" "}
        {progress.reached
          ? "reached its monthly limit"
          : "passed 80% of its limit"}
      </strong>
      <p>
        {progress.reached
          ? hold
          : `You have ${progress.left} credits left this month.`}
        {spend.asleep
          ? " The last turn finished and sandboxes are asleep. Nothing was deleted."
          : null}
      </p>
    </section>
  );
}

export function EnvironmentSpend({
  spend,
  scope,
  onTotals,
}: {
  readonly spend: SpendProjection;
  readonly scope: SpendScope;
  readonly onTotals: (() => void) | null;
}) {
  const { home, totals } = spend;
  const { sandboxes, models, storage, limit, total, countedFromUtc } = totals;
  const progress = spendProgress(total, limit);
  return (
    <SettingsPanelShell
      title="Spend"
      description={environmentLabel(home)}
      bodyClassName="border-none bg-transparent"
      descriptionIncludesScope
      headerAction={
        onTotals ? (
          <Button size="sm" variant="outline" onClick={onTotals}>
            All {home.owner} environments
          </Button>
        ) : undefined
      }
    >
      <div className="grid gap-5 text-ui-sm">
        <section className="grid gap-3 rounded-xl border border-border/60 bg-card/40 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {countedFromUtc ? period(countedFromUtc) : "This month"}
            </span>
            {progress === null ? null : (
              <Badge variant={progress.warned ? "warning" : "muted"}>
                {progress.reached
                  ? "Limit reached"
                  : `${progress.percent}% used`}
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap items-baseline gap-1.5 wrap-anywhere text-muted-foreground">
            <strong className="text-title-lg text-foreground">
              {credits(total)}
            </strong>
            {limit === null ? "credits" : `of ${credits(limit)} credits`}
          </div>
          {progress === null ? null : (
            <div className="h-1.5 overflow-hidden rounded-full bg-foreground/8">
              <div
                className={
                  progress.warned
                    ? "h-full rounded-full bg-warning"
                    : "h-full rounded-full bg-primary"
                }
                style={{ width: progress.percent + "%" }}
              />
            </div>
          )}
          <span className="text-ui-xs text-muted-foreground">
            Resets {monthDay.format(totals.resetAtMs)} (UTC)
            {progress?.over ? ` · +${progress.over} credits` : null}
          </span>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 wrap-anywhere text-muted-foreground">
            <span>
              Sandboxes{" "}
              <strong className="font-medium text-foreground">
                {credits(sandboxes)}
              </strong>
            </span>
            <span>
              Models{" "}
              <strong className="font-medium text-foreground">
                {credits(models)}
              </strong>
            </span>
            <span>
              Storage{" "}
              <strong className="font-medium text-foreground">
                {credits(storage)}
              </strong>
            </span>
          </div>
        </section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid gap-1">
            <Label htmlFor={`limit-${home.id}`}>Monthly spend limit</Label>
            {!scope.group.personal && (
              <span className="text-ui-xs text-muted-foreground">
                Only {home.owner} admins can change the limit.
              </span>
            )}
          </div>
          <SpendLimit
            key={String(spend.canSetLimit)}
            spend={spend}
            scope={scope}
            compact={false}
          />
        </div>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Bell className="size-4" />
          Notices at 80% and 100% of the monthly limit
        </div>
        <SpendThreshold spend={spend} scope={scope} />
      </div>
    </SettingsPanelShell>
  );
}

export function EnvironmentSpendTotals({
  scope,
  rows,
  onBack,
}: {
  readonly scope: SpendScope;
  readonly rows: readonly SpendProjection[];
  readonly onBack: () => void;
}) {
  return (
    <SettingsPanelShell
      title="Spend"
      description={`${scope.group.name} / All environments`}
      descriptionIncludesScope
      headerAction={
        <Button size="sm" variant="outline" onClick={onBack}>
          {environmentLabel(scope.selected)}
        </Button>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-ui-sm">
        This month in credits
        {!scope.group.personal && (
          <Badge variant="muted">{scope.group.name} admin</Badge>
        )}
      </div>
      <div className="@container divide-y divide-border/60 text-ui-sm tabular-nums wrap-anywhere">
        <div className="hidden grid-cols-[1.35fr_1fr_1fr_.8fr_.8fr_1.65fr] gap-3 px-4 py-3 text-ui-xs text-muted-foreground @3xl:grid">
          {[
            "Environment",
            "Total",
            "Sandboxes",
            "Models",
            "Storage",
            "Monthly limit",
          ].map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
        {rows.map((row) => (
          <div
            className="grid items-center gap-3 px-4 py-3 @3xl:grid-cols-[1.35fr_1fr_1fr_.8fr_.8fr_1.65fr]"
            key={row.home.id}
          >
            <div className="grid gap-0.5">
              <span className="font-medium">{row.home.name}</span>
              {row.totals.countedFromUtc ? (
                <span className="text-ui-xs text-muted-foreground">
                  {period(row.totals.countedFromUtc)}
                </span>
              ) : null}
              {row.member ? null : (
                <span className="text-ui-xs text-muted-foreground">
                  Not a member
                </span>
              )}
            </div>
            <strong className="font-medium">{credits(row.totals.total)}</strong>
            <span>
              <span className="@3xl:hidden">Sandboxes </span>
              {credits(row.totals.sandboxes)}
            </span>
            <span>
              <span className="@3xl:hidden">Models </span>
              {credits(row.totals.models)}
            </span>
            <span>
              <span className="@3xl:hidden">Storage </span>
              {credits(row.totals.storage)}
            </span>
            <SpendLimit
              key={String(row.canSetLimit)}
              spend={row}
              scope={scope}
              compact
            />
          </div>
        ))}
      </div>
      {!scope.group.personal && (
        <p className="p-4 text-ui-xs text-muted-foreground">
          {scope.group.name} admins can set limits even for environments they
          haven’t joined.
        </p>
      )}
    </SettingsPanelShell>
  );
}
