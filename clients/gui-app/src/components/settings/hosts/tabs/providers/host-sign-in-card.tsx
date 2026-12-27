import type { ReactNode } from "react";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { profileAuthStatusText } from "@/components/providers/provider-profile-model";
import { ProfilePlanBadge } from "@/components/settings/panels/provider-profile-scoped-section";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";

export interface HostSignInSwitch {
  readonly label: string;
  readonly enabled: boolean;
  readonly disabled: boolean;
  readonly onChange: (enabled: boolean) => void;
}

/** One computer's own sign-in: who it is, what it has used, and whether agents may use it. */
export function HostSignInCard(props: {
  readonly providerId: ProviderId;
  /** The signed-in account's email, or what stands in for it. */
  readonly title: string;
  /** Null when nobody is known to be signed in. */
  readonly account: ProviderProfile | null;
  readonly offline: boolean;
  readonly action: ReactNode;
  /** The account's usage limits, or null when they cannot be read now. */
  readonly limits: ReactNode;
  /** The environment profile that is this same account, which governs its use. */
  readonly coveredBy: string | null;
  /** Whose profiles agents fall back to: Personal, or the team's name. */
  readonly configurationName: string;
  readonly agentsSwitch: HostSignInSwitch | null;
}): ReactNode {
  const { agentsSwitch } = props;
  return (
    <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/60">
      <div className="flex min-w-0 flex-col gap-3 p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
            <HarnessIcon
              harnessId={providerIdToGuiHarnessId(props.providerId)}
            />
          </span>
          <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
            <p className="text-ui-sm font-medium wrap-anywhere text-foreground">
              {props.title}
            </p>
            <SignInFacts account={props.account} offline={props.offline} />
          </div>
          {props.action}
        </div>
        {props.limits}
      </div>
      {props.coveredBy === null ? null : (
        <p className="p-3 text-ui-xs text-muted-foreground">
          Same account as the profile “{props.coveredBy}”. Agents use it through
          that profile.
        </p>
      )}
      {agentsSwitch === null ? null : (
        <div className="flex min-w-0 items-center justify-between gap-4 p-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-ui-sm text-foreground">Agents can use it</p>
            <p className="text-ui-xs text-muted-foreground">
              {agentsSwitch.enabled
                ? `Turn off so agents here use only the profiles in ${props.configurationName}.`
                : `Off. Agents here use only the profiles in ${props.configurationName}.`}
            </p>
          </div>
          <Switch
            aria-label={agentsSwitch.label}
            checked={agentsSwitch.enabled}
            disabled={agentsSwitch.disabled}
            onCheckedChange={agentsSwitch.onChange}
          />
        </div>
      )}
    </div>
  );
}

function SignInFacts(props: {
  readonly account: ProviderProfile | null;
  readonly offline: boolean;
}): ReactNode {
  const { account, offline } = props;
  if (account === null && !offline) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-ui-xs text-muted-foreground">
      {account === null ? null : (
        <>
          <Badge variant="outline" size="xs">
            {profileAuthStatusText(account)}
          </Badge>
          <ProfilePlanBadge tier={account.identity?.tier ?? null} />
          {(account.identity?.email ?? null) === null ? (
            <span>No email reported</span>
          ) : null}
        </>
      )}
      {offline ? <span>Offline, last report shown</span> : null}
    </div>
  );
}
