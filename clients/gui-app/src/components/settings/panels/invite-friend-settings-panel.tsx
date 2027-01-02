/**
 * Settings ▸ Invite a friend: the person's own link, what it has earned and
 * who joined with it. It is the person's whatever the Environment picker is on.
 */
import type { Referral, Referrals } from "@traycer/protocol/auth/referrals";
import { useId, type ReactNode } from "react";
import { CopyTextButton } from "@/components/copy-text-button";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { BillingCard } from "@/components/settings/panels/billing-card";
import { INVITE_FRIEND } from "@/components/settings/panels/invite-friend-settings.definitions";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useAuthReadReferrals } from "@/hooks/auth/use-referrals-query";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

export function InviteFriendSettingsPanel(): ReactNode {
  const signedIn = useAuthStore((state) => signedInUserId(state) !== null);
  const query = useAuthReadReferrals();
  const failed = query.isError && !query.isFetching;
  return (
    <SettingsPanelShell
      title={INVITE_FRIEND.page.label}
      description={INVITE_FRIEND.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
      headerAction={
        signedIn ? (
          <RefreshIconButton
            onRefresh={async () => {
              await query.refetch();
            }}
            label="Refresh"
            refreshing={query.isFetching}
          />
        ) : undefined
      }
    >
      {signedIn ? (
        <InviteFriendBody
          referrals={query.data}
          failed={failed}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <p className="text-ui-sm text-muted-foreground">
          Sign in to see your invite link.
        </p>
      )}
    </SettingsPanelShell>
  );
}

function InviteFriendBody(props: {
  /** The last answer, which a failed refresh keeps. */
  readonly referrals: Referrals | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { referrals, failed, onRetry } = props;
  if (referrals === undefined) {
    return failed ? (
      <BillingCard testId="invite-friend-error" labelledBy={undefined}>
        <TeamReadFailed
          message="Couldn't read your invites."
          onRetry={onRetry}
        />
      </BillingCard>
    ) : (
      <SettingsPageLoading testId="invite-friend-loading">
        Loading your invites…
      </SettingsPageLoading>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      {failed ? (
        <TeamReadFailed
          message="Couldn't refresh your invites."
          onRetry={onRetry}
        />
      ) : null}
      <InviteLink referrals={referrals} />
      <Earned stats={referrals.stats} />
      <Joined referrals={referrals.referrals} />
    </div>
  );
}

function credits(amount: number): string {
  return amount === 1 ? "1 credit" : `${amount.toLocaleString()} credits`;
}

function InviteLink(props: { readonly referrals: Referrals }): ReactNode {
  const { referralLink, creditsPerReferral, referredBy } = props.referrals;
  const headingId = useId();
  const fieldId = useId();
  return (
    <BillingCard testId="invite-friend-link" labelledBy={headingId}>
      <div className="flex w-full min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id={headingId} className="text-ui-sm font-medium text-foreground">
            <label htmlFor={fieldId}>Your invite link</label>
          </h2>
          <p className="text-ui-sm text-muted-foreground">
            You both get {credits(creditsPerReferral)} the first time they pay.
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input
            id={fieldId}
            readOnly
            value={referralLink}
            className="max-w-md min-w-64 flex-1"
            onFocus={(event) => event.currentTarget.select()}
          />
          <CopyTextButton
            value={referralLink}
            label="Copy"
            ariaLabel="Copy your invite link"
            disabled={false}
          />
        </div>
        {referredBy === null ? null : (
          <p className="text-ui-sm text-muted-foreground wrap-anywhere">
            {referredBy.name ?? `@${referredBy.handle}`} invited you.
          </p>
        )}
      </div>
    </BillingCard>
  );
}

function Earned(props: { readonly stats: Referrals["stats"] }): ReactNode {
  const { totalReferrals, convertedReferrals, creditsEarned } = props.stats;
  return (
    <BillingCard testId="invite-friend-earned" labelledBy={undefined}>
      <dl className="flex flex-wrap gap-x-10 gap-y-3">
        <Figure label="Joined" value={totalReferrals} />
        <Figure label="Paid" value={convertedReferrals} />
        <Figure label="Credits you earned" value={creditsEarned} />
      </dl>
    </BillingCard>
  );
}

function Figure(props: {
  readonly label: string;
  readonly value: number;
}): ReactNode {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-ui-xs text-muted-foreground">{props.label}</dt>
      <dd className="text-title-md font-semibold tabular-nums text-foreground">
        {props.value.toLocaleString()}
      </dd>
    </div>
  );
}

function Joined(props: {
  readonly referrals: ReadonlyArray<Referral>;
}): ReactNode {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1.5"
      data-testid="invite-friend-people"
    >
      <h2
        id={headingId}
        className="px-1 text-ui-xs font-semibold text-muted-foreground"
      >
        People who joined with your link
      </h2>
      {props.referrals.length === 0 ? (
        <p className="px-1 text-ui-sm text-muted-foreground">Nobody yet.</p>
      ) : (
        <table className="w-full border-collapse text-ui-sm">
          <thead>
            <tr className="border-b border-border/60 text-left text-ui-xs text-muted-foreground">
              <th scope="col" className="px-1 py-1.5 font-medium sm:w-1/2">
                Person
              </th>
              <th scope="col" className="py-1.5 pr-3 font-medium">
                State
              </th>
              <th scope="col" className="py-1.5 pr-3 font-medium">
                Joined
              </th>
              <th scope="col" className="py-1.5 pr-1 text-right font-medium">
                Credits
              </th>
            </tr>
          </thead>
          <tbody>
            {props.referrals.map((referral) => (
              <JoinedRow
                key={`${referral.handle}:${referral.appliedAt}`}
                referral={referral}
              />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function JoinedRow(props: { readonly referral: Referral }): ReactNode {
  const { handle, status, appliedAt, creditsGranted } = props.referral;
  const paid = status === "CONVERTED";
  return (
    <tr className="border-b border-border/40 align-top last:border-b-0">
      <td className="px-1 py-1.5 wrap-anywhere text-foreground">@{handle}</td>
      <td className="py-1.5 pr-3">
        <Badge variant={paid ? "success" : "muted"} size="sm">
          {paid ? "Paid" : "Not paid yet"}
        </Badge>
      </td>
      <td className="py-1.5 pr-3 whitespace-nowrap text-muted-foreground">
        {formatSettingsDate(Date.parse(appliedAt), false)}
      </td>
      <td className="py-1.5 pr-1 text-right tabular-nums text-foreground">
        {paid ? creditsGranted.toLocaleString() : null}
      </td>
    </tr>
  );
}
