/**
 * Settings ▸ Profile and sign-in: who the person is signed in as, their email,
 * and the ways in and out of the account. Only the name, picture and email need
 * an answer; the rest is there when that read fails.
 */
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  BillingCard,
  BillingCardLoading,
} from "@/components/settings/panels/billing-card";
import { ProfileDeleteAccount } from "@/components/settings/panels/profile-delete-account";
import { PROFILE } from "@/components/settings/panels/profile-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { dashboardUrl } from "@/lib/auth/platform-base-url";
import { useOpenLink } from "@/lib/links/open-link";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  accountUserId,
  savedEmailOrNull,
  useAuthStore,
} from "@/stores/auth/auth-store";

type Person = AuthenticatedUser["user"];

export function ProfileSettingsPanel(): ReactNode {
  const userId = useAuthStore(accountUserId);
  const unverified = useAuthStore((state) => state.status === "unverified");
  const query = useAuthUser();
  // The read is the window's, so the last answer can be another sign-in's.
  const answered = query.data?.user;
  const person = answered?.id === userId ? answered : undefined;
  // A sign-in the server has not confirmed reads nothing: `null`, or no read
  // at all until Retry asks.
  const unread = query.isError || query.data === null || unverified;
  const failed = unread && !query.isFetching;
  const retry = (): void => void query.refetch();
  return (
    <SettingsPanelShell
      title={PROFILE.page.label}
      description={PROFILE.page.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
      headerAction={
        userId === null ? undefined : (
          <RefreshIconButton
            onRefresh={async () => {
              await query.refetch();
            }}
            label="Refresh"
            refreshing={query.isFetching}
          />
        )
      }
    >
      {userId === null ? (
        <p className="text-ui-sm text-muted-foreground">
          Sign in to see your profile.
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          <ProfilePerson person={person} failed={failed} onRetry={retry} />
          <SettingsGroup
            group={PROFILE.definitions.account}
            showTitle={false}
            tone="default"
            dataTestId="profile-account"
            fill={false}
          >
            {person === undefined ? null : (
              <ProfileEmail
                email={savedEmailOrNull(person.email ?? undefined)}
              />
            )}
            <ProfileSignIn />
          </SettingsGroup>
          <ProfileDeleteAccount
            email={savedEmailOrNull(person?.email ?? undefined)}
          />
        </div>
      )}
    </SettingsPanelShell>
  );
}

function ProfilePerson(props: {
  readonly person: Person | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { person, failed, onRetry } = props;
  if (person === undefined) {
    return failed ? (
      <BillingCard testId="profile-error" labelledBy={undefined}>
        <TeamReadFailed
          message="Couldn't read your account."
          onRetry={onRetry}
        />
      </BillingCard>
    ) : (
      <BillingCardLoading testId="profile-loading">
        Loading your account…
      </BillingCardLoading>
    );
  }
  const name = person.name?.trim() ?? "";
  const handle = `@${person.providerHandle}`;
  return (
    <>
      {failed ? (
        <TeamReadFailed
          message="Couldn't refresh your account."
          onRetry={onRetry}
        />
      ) : null}
      <BillingCard testId="profile-person" labelledBy={undefined}>
        <div className="flex min-w-0 items-center gap-4">
          <PersonAvatar
            userId={person.id}
            name={name.length > 0 ? name : person.providerHandle}
            avatarUrl={person.avatarUrl}
            size="lg"
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-ui-sm font-medium wrap-anywhere text-foreground">
              {name.length > 0 ? name : handle}
            </p>
            {name.length > 0 ? (
              <p className="text-ui-sm wrap-anywhere text-muted-foreground">
                {handle}
              </p>
            ) : null}
            <p className="text-ui-sm text-muted-foreground">
              Your name and picture come from the way you sign in.
            </p>
          </div>
        </div>
      </BillingCard>
    </>
  );
}

function ProfileEmail(props: { readonly email: string | null }): ReactNode {
  const { email } = props;
  const row = PROFILE.definitions.email;
  return (
    <SettingsRow
      row={row}
      dataTestId="profile-email"
      control={
        <span className="text-ui-sm wrap-anywhere text-foreground">
          {email ?? "No email"}
        </span>
      }
    />
  );
}

function ProfileSignIn(): ReactNode {
  const { signInUrl } = useRunnerHost();
  const openLink = useOpenLink();
  return (
    <SettingsRow
      row={PROFILE.definitions.signIn}
      dataTestId="profile-sign-in"
      control={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(event) =>
            void openLink(
              dashboardUrl(signInUrl, "/settings"),
              "account",
              event,
            )
          }
        >
          Open website
          <ExternalLink aria-hidden />
        </Button>
      }
    />
  );
}
