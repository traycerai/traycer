import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  MISSING_PROFILE_MESSAGE,
  PROFILE_NOT_READY_MESSAGE,
  PROFILE_REMOVED_LABEL,
} from "@traycer-clients/shared/host-transport/profile-lifecycle-rejection";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import type {
  CatalogModelsError,
  GuiHarnessCatalogEntry,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import { ProviderSetupManualCommand } from "@/components/home/pickers/harness-model-picker-auth-line";
import { ProviderSetupTerminalAction } from "@/components/home/pickers/provider-setup-terminal-action";
import { useProviderTerminalLoginScopeSupported } from "@/hooks/providers/use-provider-terminal-login-scope-support";
import {
  providerSetupActionPlacement,
  providerSetupPreparingLabel,
  providerSetupSteps,
  resolveProviderTerminalSetup,
  type ProviderTerminalSetup,
} from "@/lib/providers/provider-setup-guidance";
import { isProviderSignedOutCatalogError } from "@/lib/providers/provider-signed-out-catalog-error";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { KeyRound, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

interface PickerStateRowProps {
  readonly label: string;
  readonly icon: ReactNode | undefined;
  readonly action: ReactNode | undefined;
}
function PickerStateRow(props: PickerStateRowProps) {
  const { label, icon, action } = props;
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg p-2 text-ui-sm text-muted-foreground">
      {/* The action (when present) must stay OUTSIDE the option element: an
          `option` role's descendants are flattened/treated as disabled by
          assistive tech, which would make a nested Report issue button
          unreachable. Keeping the row's flex layout on the outer div and the
          option semantics on this inner span preserves the visual row while
          leaving the action independently focusable/announced. */}
      <span
        role="option"
        aria-selected="false"
        aria-disabled="true"
        className="flex min-w-0 items-center gap-2"
      >
        {icon}
        {label}
      </span>
      {action}
    </div>
  );
}

interface ModelRowsStateProps {
  readonly catalogLoading: boolean;
  readonly catalogError: boolean;
  readonly hostUnavailableLabel: string | null;
  readonly hasQuery: boolean;
  readonly activeProvider: GuiHarnessCatalogEntry | null;
  /** The same provider's `providers.list` row - its `loginCapability` is what
   *  decides whether a terminal sign-in applies. `null` until resolved. */
  readonly activeProviderState: ProviderCliState | null;
  readonly rowsCount: number;
  readonly onOpenProviderSettings: (focusTab: string) => void;
  readonly onOpenHostUpdates: () => void;
  /** Where a provider's setup terminal lands - see the type's doc. */
  readonly terminalLoginSurface: ProviderTerminalLoginSurface | null;
  /** The picker's run-target host, which that terminal is minted on. */
  readonly runTargetHostId: string | null;
  /** Closes the picker without opening anything else. */
  readonly onClosePicker: () => void;
  /** Starts a sign-in of the browsed account in Settings → Providers;
   *  `null` where this host takes no sign-in or no account is browsed. */
  readonly onSignInProfile: (() => void) | null;
  /** Opens the account dropdown; `null` while it is not shown. */
  readonly onChooseAccount: (() => void) | null;
  /** Lists the browsed account's models again; `null` while nothing would
   *  fetch them. */
  readonly onRetryModels: (() => void) | null;
}

export function ModelRowsState(props: ModelRowsStateProps): ReactNode | null {
  const {
    catalogLoading,
    catalogError,
    hostUnavailableLabel,
    hasQuery,
    activeProvider,
    rowsCount,
    onOpenProviderSettings,
  } = props;

  if (hostUnavailableLabel !== null && rowsCount === 0) {
    return (
      <PickerStateRow
        icon={undefined}
        label={hostUnavailableLabel}
        action={undefined}
      />
    );
  }

  if (catalogLoading && rowsCount === 0) {
    return (
      <PickerStateRow
        icon={<MutedAgentSpinner />}
        label="Loading models"
        action={undefined}
      />
    );
  }

  if (catalogError) {
    return (
      <PickerStateRow
        label="Couldn't load providers"
        icon={undefined}
        action={
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Couldn't load providers",
              message: "The harness/provider catalog could not be loaded.",
              code: null,
              source: "Model picker",
            })}
            presentation="icon"
            className={undefined}
          />
        }
      />
    );
  }

  // A provider that can't list models (unavailable / missing API key / load
  // error) surfaces its own state or CTA even while a query is present - the
  // query is moot if the provider has nothing to search.
  if (activeProvider?.available === false) {
    return unavailableProviderState(activeProvider, onOpenProviderSettings);
  }

  if (activeProvider?.modelsLoading === true) {
    return (
      <PickerStateRow
        icon={<MutedAgentSpinner />}
        label="Loading models"
        action={undefined}
      />
    );
  }

  if (activeProvider !== null && activeProvider.modelsError !== null) {
    return modelCatalogErrorState(
      activeProvider,
      activeProvider.modelsError,
      props,
    );
  }

  if (rowsCount === 0) {
    return (
      <PickerStateRow
        label={noModelsLabel(hasQuery, activeProvider)}
        icon={undefined}
        action={undefined}
      />
    );
  }

  return null;
}

function modelCatalogErrorState(
  provider: GuiHarnessCatalogEntry,
  error: CatalogModelsError,
  props: Pick<
    ModelRowsStateProps,
    | "activeProviderState"
    | "onOpenHostUpdates"
    | "terminalLoginSurface"
    | "runTargetHostId"
    | "onClosePicker"
    | "onSignInProfile"
    | "onChooseAccount"
    | "onRetryModels"
  >,
): ReactNode {
  if (error instanceof HostMethodVersionUnsatisfiedError) {
    return (
      <PickerStateRow
        label="Update this host to load models for this account."
        icon={undefined}
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={props.onOpenHostUpdates}
          >
            Host updates
          </Button>
        }
      />
    );
  }
  // The browsed account's own state: the host's sentence names the next
  // step, the button takes it, and nothing is broken, so there is no report
  // icon.
  const refusal = profileRefusalAction(error, props);
  if (refusal !== null) {
    return (
      <PickerStateRow
        label={error.message.trim()}
        icon={undefined}
        action={
          refusal.onClick === null ? undefined : (
            <Button size="sm" variant="secondary" onClick={refusal.onClick}>
              {refusal.label}
            </Button>
          )
        }
      />
    );
  }
  // A signed-out verdict for a provider whose sign-in runs in a terminal
  // gets the action that fixes it, in the space the model rows would occupy
  // - the host's "signed out, reconnect" sentence is true but names no
  // action, and the report-issue icon beside it invites a bug report for a
  // missing key.
  const setup = providerSetupCta(provider, props.activeProviderState);
  if (setup !== null) {
    return (
      <ProviderSetupCta
        providerId={setup.providerId}
        label={provider.label}
        setup={setup.setup}
        terminalLoginSurface={props.terminalLoginSurface}
        runTargetHostId={props.runTargetHostId}
        onClosePicker={props.onClosePicker}
      />
    );
  }
  // Surface the host's specific reason for API-key providers and packaged SDK
  // failures instead of a generic catch-all. Fall back when the message is
  // empty.
  const reason = error.message.trim();
  return (
    <PickerStateRow
      label={reason.length > 0 ? reason : "Couldn't load models"}
      icon={undefined}
      action={
        <ReportIssueAction
          context={createReportIssueContext({
            title: "Couldn't load models",
            message: "Models for the selected provider could not be loaded.",
            code: null,
            source: "Model picker",
          })}
          presentation="icon"
          className={undefined}
        />
      }
    />
  );
}

/**
 * The remedy for a model list refused because of the browsed account, by the
 * code a host sends this client, or by the sentence an older host sends under
 * its generic code. `null` for any other failure.
 */
function profileRefusalAction(
  error: CatalogModelsError,
  props: Pick<
    ModelRowsStateProps,
    "onSignInProfile" | "onChooseAccount" | "onRetryModels"
  >,
): {
  readonly label: string;
  readonly onClick: (() => void) | null;
} | null {
  if (!(error instanceof HostRpcError)) return null;
  switch (error.code) {
    case "signed-out-by-person":
      return { label: "Sign in", onClick: props.onSignInProfile };
    case "removed-by-person":
    case "PROFILE_NOT_FOUND":
    case "PROFILE_DISABLED":
    case "PROFILE_NOT_INHERITED":
      return { label: "Choose an account", onClick: props.onChooseAccount };
    case "PROFILE_NOT_READY":
      return { label: "Try again", onClick: props.onRetryModels };
    case "E_INVALID_ARGUMENT":
    case "RPC_ERROR":
      return olderHostRefusalAction(error.message, props);
    default:
      return null;
  }
}

/**
 * An older host's refusal of the browsed account, by its exact sentence under
 * a generic code. Any other sentence is a fault, which keeps its report row.
 */
function olderHostRefusalAction(
  message: string,
  props: Pick<ModelRowsStateProps, "onChooseAccount" | "onRetryModels">,
): {
  readonly label: string;
  readonly onClick: (() => void) | null;
} | null {
  switch (message) {
    case MISSING_PROFILE_MESSAGE:
    case PROFILE_REMOVED_LABEL:
      return { label: "Choose an account", onClick: props.onChooseAccount };
    case PROFILE_NOT_READY_MESSAGE:
      return { label: "Try again", onClick: props.onRetryModels };
    default:
      return null;
  }
}

// Scope-aware empty copy. A query that matches nothing names the harness it
// searched ("No Claude models match"); an empty harness with no query keeps the
// generic "No models available".
function noModelsLabel(
  hasQuery: boolean,
  activeProvider: GuiHarnessCatalogEntry | null,
): string {
  if (!hasQuery) return "No models available";
  if (activeProvider === null) return "No models match";
  return `No ${activeProvider.label} models match`;
}

// Availability can fail on a credential OR a binary, even for the same
// provider. Only the host's typed reason identifies the remedy. Older hosts
// without that field keep their existing API-key affordance.
function unavailableProviderState(
  provider: GuiHarnessCatalogEntry,
  onOpenProviderSettings: (focusTab: string) => void,
): ReactNode {
  if (
    provider.enabled &&
    provider.availabilityPending &&
    provider.error === null
  ) {
    return (
      <PickerStateRow
        icon={<MutedAgentSpinner />}
        label="Loading models"
        action={undefined}
      />
    );
  }

  const reason = provider.unavailableReason ?? null;
  if (reason === "missing-binary") {
    return (
      <PickerStateRow
        label={`${provider.label} CLI not found`}
        icon={undefined}
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              useProvidersFocusStore.getState().setFocusHarnessId(provider.id);
              // CLI candidates live on General; Account is the default for
              // providers that accept a key, including shared-binary aliases.
              // The tab goes THROUGH the callback rather than into the store
              // here: the callback ends by setting the focus tab itself, so a
              // write made before calling it is overwritten and lost.
              onOpenProviderSettings("general");
            }}
          >
            Set up CLI
          </Button>
        }
      />
    );
  }
  if (reason === "external-cli-required" || reason === "other") {
    // Amp's SDK ignores Traycer's CLI selection. Its error already names the
    // install command and AMP_CLI_PATH; preserve it without a Settings CTA.
    // Unclassified failures likewise get their actual reason, not a guess.
    return (
      <PickerStateRow
        label={provider.error?.trim() || `${provider.label} unavailable`}
        icon={undefined}
        action={undefined}
      />
    );
  }
  // Every other reason has returned above, so `reason` is now
  // `"missing-credential"` or `null`, and `null` means an OLD HOST that sends
  // no reason at all. Its fallback is the pre-reason behaviour: the key CTA for
  // any provider that takes a key. This used to spell that as
  // `reason === null && provider.requiresApiKey`, which narrowing makes
  // redundant - the comment is where that intent lives now.
  if (reason === "missing-credential" || provider.requiresApiKey) {
    return (
      <ProviderApiKeyCta
        harnessId={provider.id}
        label={provider.label}
        onOpenProviderSettings={onOpenProviderSettings}
      />
    );
  }
  return (
    <PickerStateRow
      label={`${provider.label} unavailable`}
      icon={undefined}
      action={undefined}
    />
  );
}

// The setup guidance to show in place of the model list, when the list failed
// with the host's signed-out verdict AND the host says this provider signs in
// from a terminal (Copilot's device code; Reasonix's credential wizard). Any
// other failure keeps the host's own reason below. The `providers.list` row
// may lag the catalog error by a fetch; until it lands this is `null` and the
// generic reason row shows, then re-resolves.
function providerSetupCta(
  provider: GuiHarnessCatalogEntry,
  state: ProviderCliState | null,
): {
  readonly providerId: ProviderId;
  readonly setup: ProviderTerminalSetup;
} | null {
  const providerId = guiHarnessIdToProviderId(provider.id);
  if (providerId === null) return null;
  const setup = resolveProviderTerminalSetup(providerId, state);
  if (setup === null) return null;
  return isProviderSignedOutCatalogError(providerId, provider.modelsError)
    ? { providerId, setup }
    : null;
}

// Shown in place of the model list when a provider that signs in from a
// terminal is signed out. Same shape as the API-key CTA below, but the action
// is the provider's terminal flow: Traycer cannot complete it itself. The
// button asks the host to open that flow in a terminal on the surface this
// picker is drawn on (an epic's canvas, or the landing terminal panel); on a
// surface with neither (a fork dialog) the steps say where the button lives.
// No Settings button, deliberately - Settings has no terminal sign-in for
// such a provider, so it would be a dead end.
function ProviderSetupCta(props: {
  readonly providerId: ProviderId;
  readonly label: string;
  readonly setup: ProviderTerminalSetup;
  readonly terminalLoginSurface: ProviderTerminalLoginSurface | null;
  readonly runTargetHostId: string | null;
  readonly onClosePicker: () => void;
}): ReactNode {
  const { setup, terminalLoginSurface } = props;
  const { guidance } = setup;
  const scopeSupport = useProviderTerminalLoginScopeSupported(
    terminalLoginSurface,
    props.runTargetHostId,
  );
  // Same single decision as the auth line: the surface is handed over only
  // where the placement draws a button, so button and steps cannot disagree.
  const placement = providerSetupActionPlacement(
    setup,
    terminalLoginSurface !== null,
    scopeSupport,
  );
  const preparingLabel = providerSetupPreparingLabel(setup, props.providerId);
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
      <span className="flex size-9 items-center justify-center rounded-full bg-primary/10 text-primary">
        <SquareTerminal className="size-4" />
      </span>
      <span className="text-ui-sm font-medium text-foreground">
        Set up {props.label}
      </span>
      <p className="max-w-[min(90vw,18rem)] text-balance text-ui-xs text-muted-foreground">
        {guidance.summary}
      </p>
      {placement === "preparing" && preparingLabel !== null ? (
        <p
          role="status"
          className="max-w-[min(90vw,18rem)] text-ui-xs text-muted-foreground"
        >
          {preparingLabel}
        </p>
      ) : null}
      <div className="max-w-[min(90vw,18rem)]">
        <ProviderSetupTerminalAction
          providerId={props.providerId}
          guidance={guidance}
          surface={placement === "here" ? terminalLoginSurface : null}
          runTargetHostId={props.runTargetHostId}
          onBeforeStart={props.onClosePicker}
        />
      </div>
      <ol className="max-w-[min(90vw,18rem)] list-decimal space-y-0.5 pl-4 text-left text-ui-xs text-muted-foreground">
        {providerSetupSteps(guidance, placement).map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {guidance.manualCommand === null ? null : (
        <p className="max-w-[min(90vw,18rem)] text-left text-ui-xs text-muted-foreground">
          <ProviderSetupManualCommand command={guidance.manualCommand} />
        </p>
      )}
    </div>
  );
}

// Shown in place of the model list when an API-key provider has no key
// configured. A friendly prompt + a one-click path to Settings → Providers where
// the key is entered.
function ProviderApiKeyCta(props: {
  readonly harnessId: GuiHarnessCatalogEntry["id"];
  readonly label: string;
  readonly onOpenProviderSettings: (focusTab: string) => void;
}): ReactNode {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
      <span className="flex size-9 items-center justify-center rounded-full bg-primary/10 text-primary">
        <KeyRound className="size-4" />
      </span>
      <span className="text-ui-sm font-medium text-foreground">
        Connect {props.label}
      </span>
      <p className="max-w-[min(90vw,16rem)] text-balance text-ui-xs text-muted-foreground">
        {props.label} needs an API key to list models and start agents. Add
        yours in Provider settings to get started.
      </p>
      <Button
        size="sm"
        variant="secondary"
        className="mt-1"
        onClick={() => {
          // Pre-select this provider in the settings panel so the user lands on
          // its API-key field, not the first provider in the rail.
          useProvidersFocusStore.getState().setFocusHarnessId(props.harnessId);
          // Unchanged destination - this CTA has always landed on the tab the
          // callback chose. Named here only because the tab is now explicit.
          props.onOpenProviderSettings("usage");
        }}
      >
        Add API key
      </Button>
    </div>
  );
}
