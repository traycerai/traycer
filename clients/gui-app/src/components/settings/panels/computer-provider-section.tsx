import { useId, type ReactNode } from "react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
} from "@traycer/protocol/host/provider-schemas";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { useHostClient } from "@/lib/host";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import type { AntigravityAccountTabContext } from "./antigravity-account-selection";
import type { ProviderTabKey } from "./provider-settings-tabs";
import { ProviderNativeMemoryGroup } from "./provider-native-memory-group";
import { ClaudeAgentLaunchGroup } from "./claude-agent-launch-group";
import { ClaudeArtifactsGroup } from "./claude-artifacts-group";
import { ProviderNativeSubagentsGroup } from "./provider-native-subagents-group";
import { ClaudeSessionNameGroup } from "./claude-session-name-group";
import { ProviderAutoJudgeSection } from "./provider-auto-judge-section";
import { ProviderCliCandidatesSection } from "./provider-cli-candidates-section";
import { ProviderModelProvidersTab } from "./provider-model-providers-tab";
import { ProviderSkillsTab } from "./provider-skills-tab";
import { ProviderPluginsTab } from "./provider-plugins-tab";
import { ProviderCatalogTimeoutGroup } from "@/components/settings/panels/provider-catalog-timeout-group";
import { providerPackPreparingForProvider } from "@/components/providers/provider-pack-readiness";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useProvidersSetEnabled } from "@/hooks/providers/use-providers-set-enabled-mutation";

/**
 * The provider's enable/disable control: one switch, and the label that names
 * its state. Enablement is a choice, so it is a switch and stays where it is
 * put: a derived "Auto" state let a provider switch itself off when a
 * background probe answered, moving the row a person had just clicked.
 */
export function ProviderEnabledAction(props: {
  readonly state: ProviderCliState;
  readonly providers: readonly ProviderCliState[];
  readonly hostId: string | null;
  readonly canEdit: boolean;
  readonly disabledLocalProfile: boolean;
}): ReactNode {
  const { state, providers, hostId, canEdit } = props;
  const id = useId();
  const setEnabled = useProvidersSetEnabled();
  const pending = useProviderProfileEnablementPending(
    useHostClient(),
    state.providerId,
  );
  const supportsProfiles = useHostSupportsMethod(
    hostId,
    "providers.setProfileEnabled",
  );
  const disabledReason = providerEnablementDisabledReason({
    enabled: state.enabled,
    enabledProviderCount: providers.filter((provider) => provider.enabled)
      .length,
    profileEnablementAvailable:
      supportsProfiles &&
      state.profiles.some((profile) => profile.kind === "managed"),
    enabledProfileCount: state.profiles.filter((profile) => profile.enabled)
      .length,
  });
  const disabled =
    !canEdit ||
    setEnabled.isPending ||
    state.profiles.some((profile) => pending(profileCommitId(profile))) ||
    (props.disabledLocalProfile && pending(null));
  return (
    <div className="flex shrink-0 items-center gap-2 text-ui-sm">
      <label htmlFor={id} className="text-muted-foreground">
        {state.enabled ? "Enabled" : "Disabled"}
      </label>
      <TooltipWrapper
        label={disabledReason}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="inline-flex">
          <Switch
            id={id}
            checked={state.enabled}
            aria-disabled={disabledReason !== null || undefined}
            disabled={disabled}
            onCheckedChange={(enabled) => {
              if (disabled || disabledReason !== null) return;
              setEnabled.mutate({
                providerId: state.providerId,
                enabled,
                profileAction: null,
              });
            }}
          />
        </span>
      </TooltipWrapper>
    </div>
  );
}

const ENABLEMENT_FLOOR_HINT = "At least one provider must stay enabled.";

function providerEnablementDisabledReason(input: {
  readonly enabled: boolean;
  readonly enabledProviderCount: number;
  readonly profileEnablementAvailable: boolean;
  readonly enabledProfileCount: number;
}): string | null {
  if (input.enabled && input.enabledProviderCount <= 1) {
    return ENABLEMENT_FLOOR_HINT;
  }
  if (
    !input.enabled &&
    input.profileEnablementAvailable &&
    input.enabledProfileCount === 0
  ) {
    return "Enable a profile before enabling this provider.";
  }
  return null;
}

export function ComputerProviderSection({
  tab,
  state,
  providers,
  hostId,
  accountContext: antigravityAccountContext,
  packVersionMenu,
}: {
  readonly tab: Exclude<ProviderTabKey, "usage" | "account" | "mcp" | "env">;
  readonly state: ProviderCliState;
  readonly providers: readonly ProviderCliState[];
  readonly hostId: string | null;
  readonly accountContext: AntigravityAccountTabContext | null;
  readonly packVersionMenu: boolean;
}): ReactNode {
  switch (tab) {
    case "general":
      return (
        <div className="flex flex-col gap-3">
          <ProviderCliCandidatesSection
            state={state}
            providers={providers}
            hostId={hostId}
            packVersionMenu={packVersionMenu}
          />
          {/* Keyed by provider: the group holds a local echo of the user's
              flip while the host's read-back is in flight, and that echo
              belongs to one provider. */}
          <ProviderNativeSubagentsGroup
            key={`subagents:${state.providerId}`}
            state={state}
          />
          {/* Keyed by provider for the same reason. */}
          <ProviderNativeMemoryGroup
            key={`memory:${state.providerId}`}
            state={state}
          />
          <ClaudeArtifactsGroup providerId={state.providerId} hostId={hostId} />
          {state.providerId === "claude-code" && hostId !== null ? (
            <ClaudeAgentLaunchGroup key={hostId} hostId={hostId} />
          ) : null}
          <ClaudeSessionNameGroup
            providerId={state.providerId}
            hostId={hostId}
          />
          <ProviderCatalogTimeoutGroup
            providerId={state.providerId}
            hostId={hostId}
          />
        </div>
      );
    case "permissions":
      // Keyed by provider, not by the stored value: this section holds a local
      // echo of the user's choice while the host's read-back is in flight, and
      // that echo belongs to one provider. Switching providers must discard it.
      return <ProviderAutoJudgeSection key={state.providerId} state={state} />;
    case "modelProviders": {
      const modelProviders = state.nativeCapabilities.modelProviders;
      if (modelProviders === null) {
        // Unreachable through the tab bar - `supportedTabsFor` only returns a
        // tab the host advertised, and a host that advertises this one fills
        // the capability block. Kept because the switch is the only place that
        // narrows the nullable block, and a `!` here would be the escape the
        // repo's type rules exist to prevent.
        return (
          <ProviderTabPlaceholder
            title="Model providers"
            description="This provider does not support upstream model provider sign-in."
          />
        );
      }
      return (
        <ProviderModelProvidersTab
          providerId={state.providerId}
          providerLabel={PROVIDER_DISPLAY_NAMES[state.providerId]}
          capabilities={modelProviders}
          // The catalog needs a managed server, so a pack that is still
          // downloading reads as "the server would not start". The provider row
          // is what tells the tab to render that as a WAIT rather than a
          // failure - see `ModelProvidersBody`.
          packPreparing={providerPackPreparingForProvider(state)}
          hiddenModelProviders={state.hiddenModelProviders}
        />
      );
    }
    case "plugins":
      return (
        <ProviderPluginsTab
          state={state}
          accountContext={antigravityAccountContext}
        />
      );
    case "skills":
      return (
        <ProviderSkillsTab
          state={state}
          accountContext={antigravityAccountContext}
        />
      );
  }
}

export function ProviderTabPlaceholder({
  title,
  description,
}: {
  readonly title: string;
  readonly description: string;
}): ReactNode {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border/60 p-4">
      <div className="text-ui-sm font-medium text-foreground">{title}</div>
      <p className="text-ui-xs text-muted-foreground">{description}</p>
    </div>
  );
}
