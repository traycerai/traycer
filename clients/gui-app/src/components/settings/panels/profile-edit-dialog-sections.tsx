import type { ReactNode } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { CopyTextButton } from "@/components/copy-text-button";
import {
  profileDisplayLabel,
  profileEnablementTooltipText,
} from "@/components/providers/provider-profile-model";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

export function ProfileEligibilityEditor(props: {
  readonly profile: ProviderProfile;
  readonly available: boolean;
  readonly pending: boolean;
  readonly disabledReason: string | null;
  readonly onSetEnabled: (enabled: boolean) => void;
}): ReactNode {
  if (!props.available) return null;
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-foreground/3 p-3">
      <div className="min-w-0">
        <div className="text-ui-sm font-medium text-foreground">
          Allow agents to use this profile
        </div>
        <div className="text-ui-xs text-muted-foreground">
          {props.profile.enabled ? "Enabled" : "Disabled"}. Disabled profiles
          stay visible but cannot start new work.
        </div>
      </div>
      <TooltipWrapper
        label={profileEnablementTooltipText(
          props.profile.enabled,
          props.disabledReason,
        )}
        side="left"
        sideOffset={6}
        align={undefined}
      >
        <span className="inline-flex shrink-0">
          <Switch
            aria-label={`Allow agents to use ${profileDisplayLabel(props.profile)}`}
            checked={props.profile.enabled}
            disabled={props.pending}
            aria-disabled={props.disabledReason !== null || undefined}
            onCheckedChange={(enabled) => {
              if (props.disabledReason !== null) return;
              props.onSetEnabled(enabled);
            }}
          />
        </span>
      </TooltipWrapper>
    </div>
  );
}

export function ProfileLaunchCommandBlock(props: {
  readonly providerId: ProviderId;
  readonly launchCommand: ProviderProfile["launchCommand"];
  /** Null where the page itself is one host's. */
  readonly hostName: string | null;
  readonly hostPicker: ReactNode;
}): ReactNode {
  const launchCommand = props.launchCommand ?? null;
  if (launchCommand === null) return null;
  const providerLabel = PROVIDER_DISPLAY_NAMES[props.providerId];

  return (
    <div className="space-y-2 rounded-lg border border-border/60 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="text-ui-sm font-medium text-foreground">
            Open from terminal
          </div>
          <p className="text-pretty text-ui-xs leading-relaxed wrap-anywhere text-muted-foreground">
            Run this command on {props.hostName ?? "this host"} to open{" "}
            {providerLabel} with this profile.
          </p>
        </div>
        {props.hostPicker}
      </div>
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-foreground/5 px-2 py-1.5">
        <span className="shrink-0 font-mono text-code-xs text-muted-foreground">
          {launchCommand.shell === "powershell" ? "PowerShell" : "sh"}
        </span>
        <code
          aria-label={`${providerLabel} profile launch command`}
          className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-code-xs text-foreground"
        >
          {launchCommand.command}
        </code>
        <CopyTextButton
          value={launchCommand.command}
          label={null}
          ariaLabel={`Copy ${providerLabel} profile launch command`}
          disabled={false}
        />
      </div>
    </div>
  );
}

export function ProfileSwitchAccountButton(props: {
  readonly description: string | null;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  readonly onSwitch: () => void;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.disabledReason}
      side="top"
      sideOffset={6}
      align={undefined}
    >
      <span className="flex w-full">
        <button
          type="button"
          aria-label="Switch account"
          className="group flex w-full items-center gap-3 rounded-lg border border-border/60 bg-foreground/3 p-3 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={props.disabled}
          onClick={props.onSwitch}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground ring-1 ring-border/60 transition-colors group-hover:text-foreground">
            <RefreshCw className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-ui-sm font-medium text-foreground">
              Switch account
            </span>
            {props.description === null ? null : (
              <span className="block text-ui-xs text-muted-foreground">
                {props.description}
              </span>
            )}
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </button>
      </span>
    </TooltipWrapper>
  );
}
