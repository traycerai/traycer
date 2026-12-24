import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  ConfigurationScopePanel,
  EditingScope,
  HostScopeDropdown,
} from "@/components/settings/environment/configuration-scope-panel";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Info, RotateCcw } from "lucide-react";
import {
  defaultShellArgs,
  isLoginShellFamily,
  windowsShellCaptionFamily,
} from "@traycer/protocol/config/shell-family";
import type {
  ConfigDetectedShell,
  ConfigEnvEntry,
} from "@traycer/protocol/host/config/index";
import type { ITraycerCli } from "@traycer-clients/shared/platform/runner-host";
import { isWindows } from "@/lib/keybindings/platform";
import { HoverCard } from "@/components/ui/hover-card";
import { usePersonalRowNotes } from "@/components/settings/personal/personal-page-context";
import { SHELL } from "@/components/settings/panels/shell-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SETTINGS_ROW_STACK } from "@/components/settings/settings-row-layout";
import {
  HostConfigUnsupportedNotice,
  LocalConfigFallbackNotice,
  NoConfigSourceNotice,
} from "@/components/settings/host-scope/host-config-notices";
import {
  HostReadFailure,
  HostScopeConnecting,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  localConfigFallbackReason,
  type LocalConfigFallbackReason,
} from "@/components/settings/host-scope/host-scope-model";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import {
  usePersonalHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { EffectiveCommandPreview } from "@/components/settings/panels/shell/effective-command-preview";
import {
  EnvOverrideEditor,
  type EnvStaleRefusal,
} from "@/components/settings/panels/env-override-editor";
import { staleWriteOf } from "@/lib/environment/stale-write";
import { ShellFlagChips } from "@/components/settings/panels/shell/shell-flag-chips";
import { ShellProgramCombobox } from "@/components/settings/panels/shell/shell-program-combobox";
import type {
  ShellConfigController,
  ShellConfigSnapshot,
  ShellProbeSource,
} from "@/components/settings/panels/shell/shell-config-controller";
import { useBridgeShellConfigController } from "@/components/settings/panels/shell/use-bridge-shell-config-controller";
import { useRpcShellConfigController } from "@/components/settings/panels/shell/use-rpc-shell-config-controller";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { HostRuntimeContext } from "@/lib/host";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useOpenLink } from "@/lib/links/open-link";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { useRunnerHost } from "@/providers/use-runner-host";

import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import {
  isAllOs,
  sameConfigurationOs,
} from "@traycer-clients/shared/environment/configuration-item-os";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useConfigurationVariablesQuery } from "@/hooks/environment/team/use-variables-query";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import { configurationShellValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
} from "@/components/settings/environment/configuration-source";
import { useEnvironmentReachLine } from "@/components/settings/environment/environment-reach-line";
import { UsedByHostsLabel } from "@/components/settings/environment/environment-host-controls";
import {
  diffingHostIdsFor,
  specificOsesOf,
  useEnvironmentOverrideHostList,
  EnvironmentHostsCompleteContext,
} from "@/components/settings/environment/environment-host-controls-model";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { VariablesIntroduction } from "@/components/settings/environment/configuration-introduction";
import { ConfigurationOsPicker } from "@/components/settings/environment/configuration-os-picker";
import { ConfigurationWriteFeedback } from "@/components/settings/environment/configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "@/components/settings/environment/configuration-write-issue";
import { ConfigurationVariableEditor } from "@/components/settings/environment/configuration-variable-editor";
import { ConfigurationReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  useConfigurationItemWrites,
  sameConfigurationItemAddress,
  configurationItemDraft,
  failureInScope,
  pendingWriteInScope,
  shellWriteScope,
  type ConfigurationItemWrites,
  type ConfigurationItemWrite,
  type PendingItemWrite,
} from "@/components/settings/environment/configuration-item-writes";
import {
  ConfigurationItemWriteStatus,
  ConfigurationItemWriteError,
  ConfigurationPendingWriteStatus,
} from "@/components/settings/environment/configuration-item-write-status";

const PANEL_DESCRIPTION =
  "How Traycer launches terminals, the host, and provider harnesses. New terminals pick up shell changes immediately; variable changes apply on restart.";
const PERSONAL_PANEL_DESCRIPTION =
  "Plain values every computer and sandbox running Personal gets, and the shell agents run in.";
const SAVED_FLASH_MS = 1600;
const OS_LABELS = {
  any: "All operating systems",
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
} as const;

function variablesEmptyLabel(personal: boolean): ReactNode {
  return (
    <>
      {personal
        ? "Variables are plain values every computer and sandbox running Personal gets."
        : "No variables yet. Values you add here reach this host and the agents it runs, once the host restarts."}{" "}
      Keep passwords and keys in{" "}
      <Button
        type="button"
        variant="link"
        size="inline"
        onClick={() => navigateToSettingsSection("secrets")}
      >
        Secrets
      </Button>
      .
    </>
  );
}
type ShellSaveTarget = "program" | "flags";

// WSL is the one shell selection where the choice silently diverges from what
// agents see: agent chats stay Windows processes, so tools installed inside
// WSL never reach them. Every other family behaves as users expect
// (PowerShell / Git Bash profiles are read into the agent env), so only WSL
// earns a caption (Windows hosts only) - one quiet line under the picker, with
// the WSLg remedy behind a hover card instead of inline prose.
const WSL_INSTALL_DOCS_URL = "https://docs.traycer.ai/install#windows-via-wsl";

/**
 * The WSL install docs anchor. `href` stays for anchor semantics; the click
 * goes through `openLink` because the app owns every URL egress (A6) and a
 * bare `target="_blank"` would bypass the setting entirely.
 */
function WslInstallDocsLink(props: {
  readonly className: string;
  readonly ariaLabel: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <a
      href={WSL_INSTALL_DOCS_URL}
      aria-label={props.ariaLabel}
      className={props.className}
      onClick={(event) => {
        event.preventDefault();
        void openLink(WSL_INSTALL_DOCS_URL, "docs", null);
      }}
    >
      {props.children}
    </a>
  );
}

/** Final path segment of the resolved shell, used to name its flags. */
function programName(path: string): string {
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] || path;
}

/**
 * Whether the visible flags differ from the selected program's family default.
 * Thanks to the store's canonicalisation, this is exactly "a stored deviation
 * exists", and it drives the "Restore default flags" affordance.
 */
function flagsDeviateFromDefault(
  path: string,
  args: readonly string[],
): boolean {
  const familyDefault = defaultShellArgs(path);
  return (
    args.length !== familyDefault.length ||
    args.some((flag, i) => flag !== familyDefault[i])
  );
}

/**
 * The method every `config.shell.*` write travels beside. The whole family
 * lands in one host release, so one representative answers "can this host be
 * configured from here at all?" for the page.
 */
const SHELL_CONFIG_GATE_METHOD = "config.shell.get";

/**
 * Shell + host environment for the SELECTED host, over that host's own config
 * RPC — local and remote alike, one code path.
 *
 * The single exception is deliberate and lives in `localConfigFallbackReason`:
 * when the host being configured is THIS computer's and its process cannot
 * answer — stopped, or running a version that predates these methods — the
 * local CLI bridge answers instead, against the same on-disk store the host
 * loads, under a notice that says which. Both are states in which the RPC-only
 * page would go dark exactly when someone needs it: one while debugging a host
 * that will not start, the other for the whole window in which the app has
 * updated and the host it manages has not. Two paths, stated rather than hidden.
 *
 * A REMOTE host in either state gets the notice, not the bridge — there is no
 * local truth about it to fall back to.
 */
export function ShellSettingsPanel() {
  const source = useConfigurationSource();
  // Keyed by configuration: a draft or a write's outcome stays with the
  // configuration it was made in.
  const configurationKey = useConfigurationKey();
  return source.kind === "pool" ? (
    <ConfigurationScopePanel
      section="shell"
      environmentId={source.environmentId}
    >
      {({ chooseHost }) => (
        <ServiceShellSettingsPanel chooseHost={(id) => chooseHost(id, null)} />
      )}
    </ConfigurationScopePanel>
  ) : (
    <HostShellSettingsPanel key={configurationKey} />
  );
}

function HostShellSettingsPanel() {
  const scope = usePersonalHostScope();
  // Hoisted above the branch, because the branch itself depends on it. The
  // nullable form is load-bearing: `false` is a host that HANDSHAKED without
  // the methods, while `null` is "no handshake yet" — and the panel's own first
  // RPC is what produces one. Treating `null` as absent would divert a capable
  // host onto the bridge permanently, before its RPC path was ever tried.
  const supported = useHostMethodSupport(
    scope.hostId,
    SHELL_CONFIG_GATE_METHOD,
  );
  // Also before the branch — hooks may not be conditional. Null for every scope
  // that is not an explicit, resolved pick.
  const scopedBinding = useScopedHostBinding(scope);
  const fallbackReason = localConfigFallbackReason(scope.host, supported);
  const pick = useEnvironmentPick();
  const localHostName =
    pick.kind === "local" &&
    scope.host !== null &&
    scope.host.hostId === pick.hostId &&
    scope.host.name.trim().length > 0
      ? scope.host.name.trim()
      : null;
  const localReachLine = useEnvironmentReachLine(localHostName);
  const description =
    localReachLine ??
    (pick.kind === "personal" ? PERSONAL_PANEL_DESCRIPTION : PANEL_DESCRIPTION);
  // Both `false` outcomes below — the bridge fallback and the remote capability
  // notice — park every host read this page owns, which would also park the
  // handshake that overturns the verdict. The probe is what keeps the answer
  // refutable; `scope.client` (never the ambient one) so it asks the host this
  // page is actually showing.
  useHostCapabilityProbe({
    client: scope.client,
    stale: supported === false,
    incarnation: [
      scope.host?.version ?? null,
      scope.host?.connectable ?? false,
    ],
  });

  if (fallbackReason !== null) {
    return (
      <ShellSettingsPanelOverLocalStore
        hostName={scope.hostLabel}
        reason={fallbackReason}
        description={description}
      />
    );
  }

  const inner = (
    <SettingsPanelShell
      title={SHELL.page.label}
      description={description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <HostScopeGate
        scope={scope}
        loading={<SettingsPageLoading />}
        skeleton={<HostScopeConnecting hostName={scope.hostLabel} />}
      >
        <ShellSettingsPanelOverRpc scope={scope} supported={supported} />
      </HostScopeGate>
    </SettingsPanelShell>
  );
  // Only a genuinely resolved override re-provides the runtime; `following`
  // already points at this host, and the non-ready states have no client at
  // all and fall to the gate above.
  if (scopedBinding === null) return inner;
  return (
    <HostRuntimeContext.Provider value={scopedBinding}>
      {inner}
    </HostRuntimeContext.Provider>
  );
}

/**
 * Everything that talks to the scoped host, mounted only once the gate has
 * proven there is a client behind the host name.
 */
function ShellSettingsPanelOverRpc(props: {
  readonly scope: HostScope;
  /** Resolved by the panel above, which branches on it. `null` = not yet known. */
  readonly supported: boolean | null;
}) {
  const { scope, supported } = props;
  const runnerHost = useRunnerHost();
  // A native file dialog can only name paths on THIS machine, so it is offered
  // only when this machine is the one being configured. Every other target
  // degrades to the picker's typed-path field, which works everywhere.
  const pickProgramFile =
    scope.host?.isLocalMachine === true
      ? (runnerHost.traycerCli?.pickShellProgramFile ?? null)
      : null;
  const controller = useRpcShellConfigController({
    enabled: supported !== false,
    pickProgramFile,
  });

  // Only a REMOTE host reaches this: a local one with the same answer took the
  // bridge fallback above, where there is a local store that describes it.
  if (supported === false) {
    return (
      <HostConfigUnsupportedNotice
        hostName={scope.hostLabel}
        subject="shell configuration"
      />
    );
  }
  return <ShellSettingsPanelBody controller={controller} notice={null} />;
}

/**
 * This computer's host, unable to answer for itself: the CLI bridge reads the
 * same on-disk store the host will load.
 */
function ShellSettingsPanelOverLocalStore(props: {
  readonly hostName: string;
  readonly reason: LocalConfigFallbackReason;
  readonly description: string;
}) {
  const runnerHost = useRunnerHost();
  const traycerCli = runnerHost.traycerCli;
  if (traycerCli === null) {
    return (
      <SettingsPanelShell
        title={SHELL.page.label}
        description={props.description}
      >
        <NoConfigSourceNotice hostName={props.hostName} />
      </SettingsPanelShell>
    );
  }
  return (
    <SettingsPanelShell
      title={SHELL.page.label}
      description={props.description}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <ShellSettingsPanelOverBridge
        traycerCli={traycerCli}
        hostName={props.hostName}
        reason={props.reason}
      />
    </SettingsPanelShell>
  );
}

function ShellSettingsPanelOverBridge(props: {
  readonly traycerCli: ITraycerCli;
  readonly hostName: string;
  readonly reason: LocalConfigFallbackReason;
}) {
  const controller = useBridgeShellConfigController({
    traycerCli: props.traycerCli,
  });
  return (
    <ShellSettingsPanelBody
      controller={controller}
      notice={
        <LocalConfigFallbackNotice
          hostName={props.hostName}
          reason={props.reason}
        />
      }
    />
  );
}

/**
 * The editor itself, identical for both transports — see `ShellConfigController`
 * for why that identity is the point.
 */
function ShellSettingsPanelBody(props: {
  readonly controller: ShellConfigController;
  /** Rendered above the cards; the stopped-local banner, or nothing. */
  readonly notice: ReactNode;
}) {
  const { controller } = props;
  const compact = useSettingsDensity() === "compact";

  const config = controller.config;
  const shells = controller.shells;
  const overrides = controller.overrides;

  const shellPending = controller.shellPending;
  const envPending = controller.envPending;
  const [shellSaveTarget, setShellSaveTarget] =
    useState<ShellSaveTarget | null>(null);
  const [shellSavedTarget, setShellSavedTarget] =
    useState<ShellSaveTarget | null>(null);
  const [envSaveActive, setEnvSaveActive] = useState(false);
  const [envJustSaved, setEnvJustSaved] = useState(false);
  const shellSavedFlashRef = useRef<number | null>(null);
  const envSavedFlashRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (shellSavedFlashRef.current !== null) {
        window.clearTimeout(shellSavedFlashRef.current);
      }
      if (envSavedFlashRef.current !== null) {
        window.clearTimeout(envSavedFlashRef.current);
      }
    };
  }, []);

  const beginShellSave = (target: ShellSaveTarget): void => {
    if (shellSavedFlashRef.current !== null) {
      window.clearTimeout(shellSavedFlashRef.current);
      shellSavedFlashRef.current = null;
    }
    setShellSavedTarget(null);
    setShellSaveTarget(target);
  };
  const finishShellSave = (target: ShellSaveTarget): void => {
    setShellSaveTarget(null);
    setShellSavedTarget(target);
    shellSavedFlashRef.current = window.setTimeout(() => {
      shellSavedFlashRef.current = null;
      setShellSavedTarget(null);
    }, SAVED_FLASH_MS);
  };
  const cancelShellSave = (): void => {
    setShellSaveTarget(null);
  };
  const beginEnvSave = (): void => {
    if (envSavedFlashRef.current !== null) {
      window.clearTimeout(envSavedFlashRef.current);
      envSavedFlashRef.current = null;
    }
    setEnvJustSaved(false);
    setEnvSaveActive(true);
  };
  const finishEnvSave = (): void => {
    setEnvSaveActive(false);
    setEnvJustSaved(true);
    envSavedFlashRef.current = window.setTimeout(() => {
      envSavedFlashRef.current = null;
      setEnvJustSaved(false);
    }, SAVED_FLASH_MS);
  };
  const cancelEnvSave = (): void => {
    setEnvSaveActive(false);
  };

  const shellSaveCallbacks = (target: ShellSaveTarget) => ({
    onSuccess: () => finishShellSave(target),
    onError: cancelShellSave,
  });
  // A save of the row named `rowKey` refused because the setting changed
  // elsewhere first: the row drops its draft for the setting as re-read.
  const [envStaleRefusal, setEnvStaleRefusal] =
    useState<EnvStaleRefusal | null>(null);
  const envSaveCallbacks = (rowKey: string) => ({
    onSuccess: finishEnvSave,
    onError: (error: unknown) => {
      cancelEnvSave();
      if (staleWriteOf(error) === null) return;
      setEnvStaleRefusal((current) => ({
        key: rowKey,
        seq: current === null ? 1 : current.seq + 1,
      }));
    },
  });

  const onSavePath = (path: string): void => {
    if (shellPending) return;
    beginShellSave("program");
    controller.setShell({ path, args: null }, shellSaveCallbacks("program"));
  };
  const onAddShell = (path: string): void => {
    if (shellPending) return;
    beginShellSave("program");
    controller.addShell(path, shellSaveCallbacks("program"));
  };
  const onRemoveShell = (path: string): void => {
    if (shellPending) return;
    beginShellSave("program");
    controller.removeShell(path, shellSaveCallbacks("program"));
  };
  // Picking "System default" clears only the selection, returning to the login
  // shell; remembered shells and their flags are kept (the login shell's own
  // flags are inherited).
  const onUseSystemDefault = (): void => {
    if (shellPending) return;
    beginShellSave("program");
    controller.resetShell(shellSaveCallbacks("program"));
  };
  const onAddFlag = (flag: string): void => {
    if (config === undefined || shellPending) return;
    beginShellSave("flags");
    controller.setShell(
      { path: null, args: [...config.args, flag] },
      shellSaveCallbacks("flags"),
    );
  };
  const onRemoveFlag = (index: number): void => {
    if (config === undefined || shellPending) return;
    beginShellSave("flags");
    controller.setShell(
      { path: null, args: config.args.filter((_, i) => i !== index) },
      shellSaveCallbacks("flags"),
    );
  };
  // Restore the SELECTED shell's flags to its family default, keeping the shell
  // remembered. Works in the synthesised state too (reverting the login shell).
  const onRevertFlags = (): void => {
    if (config === undefined || shellPending) return;
    beginShellSave("flags");
    controller.revertShellArgs(config.path, shellSaveCallbacks("flags"));
  };
  const onEnvCommit = (
    oldKey: string,
    newKey: string,
    value: string | null,
  ): Promise<void> => {
    if (envPending)
      return Promise.reject(new Error("A variable is already being saved."));
    beginEnvSave();
    return new Promise((resolve, reject) => {
      const feedback = envSaveCallbacks(oldKey);
      const callbacks = {
        onSuccess: () => {
          feedback.onSuccess();
          resolve();
        },
        onError: (error: unknown) => {
          feedback.onError(error);
          reject(
            error instanceof Error
              ? error
              : new Error("Couldn't save this variable."),
          );
        },
      };
      if (oldKey === newKey) {
        controller.setEnv({ key: newKey, value }, callbacks);
      } else {
        // The controller owns set-new then delete-old across panel unmount.
        controller.renameEnv({ oldKey, newKey, value }, callbacks);
      }
    });
  };
  const onEnvDelete = (key: string): Promise<void> => {
    if (envPending)
      return Promise.reject(new Error("A variable is already being saved."));
    beginEnvSave();
    return new Promise((resolve, reject) => {
      const feedback = envSaveCallbacks(key);
      controller.deleteEnv(key, {
        onSuccess: () => {
          feedback.onSuccess();
          resolve();
        },
        onError: (error: unknown) => {
          feedback.onError(error);
          reject(
            error instanceof Error
              ? error
              : new Error("Couldn't save this variable."),
          );
        },
      });
    });
  };
  return (
    <div className={cn("flex flex-col", compact ? "gap-3.5" : "gap-5")}>
      {props.notice}
      <TerminalShellGroup
        kind="computer"
        compact={compact}
        config={config}
        configError={controller.configError}
        onRetryConfig={controller.retryConfig}
        shells={shells}
        onRefreshShells={controller.refreshShells}
        shellsRefreshing={controller.shellsRefreshing}
        probeSource={controller.probeSource}
        pending={shellPending}
        saveTarget={shellSaveTarget}
        savedTarget={shellSavedTarget}
        onSavePath={onSavePath}
        onAddShell={onAddShell}
        onRemoveShell={onRemoveShell}
        onUseSystemDefault={onUseSystemDefault}
        onAddFlag={onAddFlag}
        onRemoveFlag={onRemoveFlag}
        onRevertFlags={onRevertFlags}
      />

      <HostEnvironmentGroup
        compact={compact}
        overrides={overrides}
        pending={envPending}
        saveActive={envSaveActive}
        justSaved={envJustSaved}
        staleRefusal={envStaleRefusal}
        onCommit={onEnvCommit}
        onDelete={onEnvDelete}
      />
    </div>
  );
}

/**
 * What the shell card shows when there is no config to show.
 *
 * A failed read is not a slow one, and these queries do not retry: without the
 * error arm a remote host that drops mid-read leaves the card skeletoning
 * forever, with no error text and no way back. Extracted rather than inlined so
 * the third state does not push `TerminalShellGroup` past the complexity ceiling.
 */
function ShellConfigUnavailable(props: {
  readonly compact: boolean;
  readonly configError: Error | null;
  readonly onRetryConfig: () => void;
}): ReactNode {
  if (props.configError === null) {
    return (
      <div className={cn(props.compact ? "p-4" : "p-5")}>
        <ShellCardSkeleton />
      </div>
    );
  }
  return (
    <div
      className={cn("space-y-3", props.compact ? "p-4" : "p-5")}
      data-testid="shell-config-read-failed"
    >
      <p className="text-ui-sm text-muted-foreground">
        <HostReadFailure
          scope="picked"
          error={
            props.configError instanceof HostRpcError ? props.configError : null
          }
          form="line"
        >
          Couldn&apos;t read this host&apos;s shell settings.
        </HostReadFailure>
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={props.onRetryConfig}
      >
        Try again
      </Button>
    </div>
  );
}

type ServiceShellEditor = {
  readonly kind: "service";
  readonly path: string;
  readonly args: readonly string[];
  readonly pending: boolean;
  readonly canEdit: boolean;
  readonly hasItem: boolean;
  readonly changed: boolean;
  readonly saving: boolean;
  readonly status: ReactNode;
  readonly onPath: (path: string) => void;
  readonly onAddFlag: (flag: string) => void;
  readonly onRemoveFlag: (index: number) => void;
  readonly onRemove: () => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
};

function TerminalShellGroup(
  props:
    | ServiceShellEditor
    | {
        readonly kind: "computer";
        readonly compact: boolean;
        readonly config: ShellConfigSnapshot | undefined;
        readonly configError: Error | null;
        readonly onRetryConfig: () => void;
        readonly shells: readonly ConfigDetectedShell[];
        readonly onRefreshShells: () => void;
        readonly shellsRefreshing: boolean;
        readonly probeSource: ShellProbeSource;
        readonly pending: boolean;
        readonly saveTarget: ShellSaveTarget | null;
        readonly savedTarget: ShellSaveTarget | null;
        readonly onSavePath: (path: string) => void;
        readonly onAddShell: (path: string) => void;
        readonly onRemoveShell: (path: string) => void;
        readonly onUseSystemDefault: () => void;
        readonly onAddFlag: (flag: string) => void;
        readonly onRemoveFlag: (index: number) => void;
        readonly onRevertFlags: () => void;
      },
) {
  if (props.kind === "service") return <ServiceShellFields {...props} />;
  const { config } = props;
  const wslCaption = resolveWslCaption(config, props.shells);
  const showWslCaption = wslCaption !== null;
  return (
    <SettingsGroup
      group={SHELL.definitions.terminalShell}
      showTitle
      tone="default"
      dataTestId="terminal-shell-settings"
      fill={false}
    >
      <>
        <TransientSaveLiveStatus
          pending={props.pending ? props.saveTarget === "program" : false}
          saved={props.savedTarget === "program"}
          label="Shell program"
        />
        <TransientSaveLiveStatus
          pending={props.pending ? props.saveTarget === "flags" : false}
          saved={props.savedTarget === "flags"}
          label="Startup flags"
        />
        {config === undefined || props.configError !== null ? (
          <ShellConfigUnavailable
            compact={props.compact}
            configError={props.configError}
            onRetryConfig={props.onRetryConfig}
          />
        ) : (
          <div>
            <div className={props.compact ? "p-3" : "p-5"}>
              <EffectiveCommandPreview path={config.path} args={config.args} />
            </div>
            <ShellProgramAndFlags
              kind="computer"
              compact={props.compact}
              showWslCaption={showWslCaption}
              args={config.args}
              pending={props.pending}
              onAddFlag={props.onAddFlag}
              onRemoveFlag={props.onRemoveFlag}
              programLabel={
                <>
                  <div className="text-ui-sm font-medium text-foreground">
                    Shell program
                  </div>
                  <p className="text-ui-xs text-muted-foreground">
                    Pick a shell, or add any program on this computer.
                  </p>
                </>
              }
              program={
                <div className="flex max-w-full items-center gap-2">
                  <ShellProgramCombobox
                    value={config.path}
                    synthesised={config.synthesised}
                    shells={props.shells}
                    probeSource={props.probeSource}
                    disabled={props.pending}
                    onSelect={props.onSavePath}
                    onAdd={props.onAddShell}
                    onRemove={props.onRemoveShell}
                    onUseSystemDefault={props.onUseSystemDefault}
                    onRefresh={props.onRefreshShells}
                    refreshing={props.shellsRefreshing}
                  />
                  <TransientSaveIndicator
                    pending={
                      props.pending ? props.saveTarget === "program" : false
                    }
                    saved={props.savedTarget === "program"}
                    testId="settings-shell-program-saving-spinner"
                  />
                </div>
              }
              programAfter={<WslCaptionSlot caption={wslCaption} />}
              flagsLabel={
                <>
                  <div className="text-ui-sm font-medium text-foreground">{`Startup flags for ${programName(config.path)}`}</div>
                  <p className="text-ui-xs text-muted-foreground">
                    {isLoginShellFamily(config.path)
                      ? "“-i -l” loads your full shell profile (PATH, aliases)."
                      : `Passed to ${programName(config.path)} each time a terminal opens.`}
                  </p>
                </>
              }
              flagsAfter={
                <>
                  <button
                    type="button"
                    disabled={
                      props.pending ||
                      !flagsDeviateFromDefault(config.path, config.args)
                    }
                    onClick={props.onRevertFlags}
                    className="inline-flex items-center gap-1 text-ui-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                  >
                    <RotateCcw className="size-3" />
                    Restore default flags
                  </button>
                  <TransientSaveIndicator
                    pending={
                      props.pending ? props.saveTarget === "flags" : false
                    }
                    saved={props.savedTarget === "flags"}
                    testId="settings-shell-flags-saving-spinner"
                  />
                </>
              }
            />
          </div>
        )}
      </>
    </SettingsGroup>
  );
}

/** The program and flags are one form; each source supplies its own program control. */
function ShellProgramAndFlags(
  props: {
    readonly args: readonly string[];
    readonly pending: boolean;
    readonly onAddFlag: (flag: string) => void;
    readonly onRemoveFlag: (index: number) => void;
    readonly program: ReactNode;
  } & (
    | {
        readonly kind: "computer";
        readonly compact: boolean;
        readonly showWslCaption: boolean;
        readonly programLabel: ReactNode;
        readonly programAfter: ReactNode;
        readonly flagsLabel: ReactNode;
        readonly flagsAfter: ReactNode;
      }
    | { readonly kind: "service" }
  ),
): ReactNode {
  const computer = props.kind === "computer";
  return (
    <>
      <div
        className={
          computer
            ? cn(
                "flex flex-wrap justify-between gap-4 border-t border-border/40",
                props.showWslCaption ? "items-start" : "items-center",
                SETTINGS_ROW_STACK.container,
                props.compact ? "px-4 py-2.5" : "px-5 py-4",
              )
            : "contents"
        }
      >
        {computer ? (
          <div
            className={cn("min-w-0 flex-1 space-y-1", SETTINGS_ROW_STACK.label)}
          >
            {props.programLabel}
          </div>
        ) : null}
        <div
          className={
            computer
              ? "flex max-w-full flex-col items-end gap-1.5 max-md:items-start"
              : "contents"
          }
        >
          {props.program}
          {computer ? props.programAfter : null}
        </div>
      </div>
      <div
        className={
          computer
            ? cn(
                "flex flex-wrap items-start justify-between gap-4 border-t border-border/40",
                SETTINGS_ROW_STACK.container,
                props.compact ? "px-4 py-2.5" : "px-5 py-4",
              )
            : "contents"
        }
      >
        {computer ? (
          <div
            className={cn("min-w-0 flex-1 space-y-1", SETTINGS_ROW_STACK.label)}
          >
            {props.flagsLabel}
          </div>
        ) : null}
        <div
          className={cn(
            computer
              ? "flex max-w-full flex-wrap items-center justify-end gap-2"
              : "contents",
            computer && SETTINGS_ROW_STACK.control,
          )}
        >
          <ShellFlagChips
            args={props.args}
            disabled={props.pending}
            onAdd={props.onAddFlag}
            onRemove={props.onRemoveFlag}
          />
          {computer ? props.flagsAfter : null}
        </div>
      </div>
    </>
  );
}

/**
 * The WSL boundary in one quiet line: the setting changes terminal tabs, but
 * the host and agent chats stay Windows processes. The full explanation and
 * the primary remedy (the Linux Traycer app running through WSLg) live
 * in the hover card - reachable because `HoverCard`'s safe pointer path lets
 * the pointer travel into the card's link. The card's content is outside the
 * tab order, so the Info glyph is itself a focusable anchor to the install
 * page - keyboard users reach the remedy without a mouse.
 */
function WslAgentCaption() {
  return (
    <HoverCard
      trigger={
        <span className="inline-flex cursor-default items-center gap-1.5 text-ui-xs text-muted-foreground">
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-[var(--term-ansi-yellow)]"
          />
          WSL applies to terminal tabs only
          <WslInstallDocsLink
            ariaLabel="Install Traycer in WSL"
            className="rounded transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Info className="size-3" />
          </WslInstallDocsLink>
        </span>
      }
      content={
        <>
          <p className="text-muted-foreground">
            Choosing WSL here changes the shell for new terminal tabs. It does
            not move the Traycer host or agents into WSL.
          </p>
          <WslInstallDocsLink
            ariaLabel={undefined}
            className="inline-block font-medium text-foreground underline underline-offset-4 hover:opacity-80"
          >
            Install Traycer in WSL
          </WslInstallDocsLink>
        </>
      }
      appearance="preview"
      semantics={{ role: "dialog", label: "WSL applies to terminal tabs only" }}
      side="bottom"
      align="end"
      sideOffset={4}
      enabled
      open={null}
      onOpenChange={null}
      testId={null}
      className="w-[min(90vw,20rem)] space-y-2 text-ui-xs"
    />
  );
}

type WslHealthValue = NonNullable<ConfigDetectedShell["wslHealth"]>;

/** Which caption (if any) belongs under the picker; see {@link resolveWslCaption}. */
type WslCaption =
  | { readonly kind: "unavailable"; readonly health: WslHealthValue }
  | { readonly kind: "scoping" }
  | null;

/**
 * The one caption slot under a WSL shell pick, in priority order.
 *
 * The configured shell can already BE a broken WSL (picked before it broke, or
 * set via the CLI), which outranks the quiet scoping note: terminals failing to
 * start is not a trade-off to mention, it is the thing to fix.
 *
 * That arm keys off `wslHealth` and NOTHING else. The annotation is computed on
 * the machine being configured and only ever set for a Windows `wsl.exe`, so it
 * stays truthful when a macOS or Linux GUI configures a remote Windows host -
 * where `isWindows()`, which reads the RENDERER's platform, would wrongly say
 * "not Windows" and hide the warning. The scoping note has no host-side signal
 * of its own, so it keeps the renderer-platform gate it shipped with.
 */
function resolveWslCaption(
  config: ShellConfigSnapshot | undefined,
  shells: readonly ConfigDetectedShell[],
): WslCaption {
  if (config === undefined) return null;
  const health = shells.find(
    // win32 paths, so case-insensitive; only such rows carry `wslHealth`.
    (shell) => shell.path.toLowerCase() === config.path.toLowerCase(),
  )?.wslHealth;
  if (health !== undefined) return { kind: "unavailable", health };
  if (isWindows() && windowsShellCaptionFamily(config.path) === "wsl") {
    return { kind: "scoping" };
  }
  return null;
}

function WslCaptionSlot(props: { readonly caption: WslCaption }) {
  const { caption } = props;
  if (caption === null) return null;
  if (caption.kind === "unavailable") {
    return <WslUnavailableCaption health={caption.health} />;
  }
  return <WslAgentCaption />;
}

/**
 * The caption when the CONFIGURED shell is a WSL that cannot host a terminal:
 * a new tab would spawn wsl.exe, which prints usage text (the installer stub)
 * or "no distributions" and exits immediately - the user experiences terminals
 * that never start. Red, not amber: this is not a trade-off note like
 * `WslAgentCaption`, it is "your terminals are broken until you act", and the
 * hover card carries the one command that fixes it.
 */
function WslUnavailableCaption(props: { readonly health: WslHealthValue }) {
  const notInstalled = props.health === "not-installed";
  return (
    <HoverCard
      trigger={
        <span
          data-testid="settings-shell-wsl-unavailable"
          className="inline-flex cursor-default items-center gap-1.5 text-ui-xs text-muted-foreground"
        >
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-[var(--term-ansi-red)]"
          />
          {notInstalled
            ? "WSL isn't installed — terminals won't start"
            : "WSL has no Linux distribution — terminals won't start"}
          <WslInstallDocsLink
            ariaLabel="Install Traycer in WSL"
            className="rounded transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Info className="size-3" />
          </WslInstallDocsLink>
        </span>
      }
      content={
        <>
          <p className="text-muted-foreground">
            {notInstalled
              ? "wsl.exe on this computer is only the Windows installer stub, so a terminal tab opens, prints its usage text, and exits. Run the command below from an elevated terminal, restart Windows, then re-detect shells."
              : "WSL runs, but no Linux distribution is registered, so a terminal tab exits immediately. Run the command below, then re-detect shells."}
          </p>
          <code className="block rounded bg-foreground/5 px-2 py-1 font-mono">
            {notInstalled ? "wsl --install" : "wsl --install -d Ubuntu"}
          </code>
          <WslInstallDocsLink
            ariaLabel={undefined}
            className="inline-block font-medium text-foreground underline underline-offset-4 hover:opacity-80"
          >
            Install Traycer in WSL
          </WslInstallDocsLink>
        </>
      }
      appearance="preview"
      semantics={{
        role: "dialog",
        label: notInstalled
          ? "WSL isn't installed"
          : "WSL has no Linux distribution",
      }}
      side="bottom"
      align="end"
      sideOffset={4}
      enabled
      open={null}
      onOpenChange={null}
      testId={null}
      className="w-[min(90vw,20rem)] space-y-2 text-ui-xs"
    />
  );
}

function HostEnvironmentGroup(props: {
  readonly compact: boolean;
  readonly overrides: readonly ConfigEnvEntry[];
  readonly pending: boolean;
  readonly saveActive: boolean;
  readonly justSaved: boolean;
  readonly staleRefusal: EnvStaleRefusal | null;
  readonly onCommit: (
    oldKey: string,
    newKey: string,
    value: string | null,
  ) => Promise<void>;
  readonly onDelete: (key: string) => Promise<void>;
}) {
  const viewerId = useCloudChatViewerId();
  const configurationKey = useConfigurationKey();
  // A variable's only note is Pending: no computer keeps its own value.
  const rowNotes = new Map<string, ReactNode>();
  const personalNotes = usePersonalRowNotes(VARIABLE_NOTES);
  for (const [key] of personalNotes) rowNotes.set(key, "Pending");
  const personal = useEnvironmentPick().kind === "personal";
  return (
    <SettingsGroup
      group={SHELL.definitions.hostEnvironment}
      showTitle
      tone="default"
      dataTestId="host-environment-settings"
      fill={false}
    >
      <>
        <TransientSaveLiveStatus
          pending={props.pending ? props.saveActive : false}
          saved={props.justSaved}
          label="Variables"
        />
        <div
          className={cn(
            // muted-fill-ok: /15 wash under its own border-b border-border/40
            "flex flex-wrap items-center justify-between gap-3 border-b border-border/40 bg-muted/15",
            props.compact ? "px-4 py-2.5" : "px-5 py-3",
          )}
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-ui-xs text-muted-foreground">
              Per-provider variables live in Settings → Providers.
            </p>
          </div>
          <TransientSaveIndicator
            pending={props.pending ? props.saveActive : false}
            saved={props.justSaved}
            testId="settings-shell-environment-saving-spinner"
          />
        </div>
        <div className={props.compact ? "p-4" : "p-5"}>
          <EnvOverrideEditor
            onFreshAddOpenChange={undefined}
            key={JSON.stringify([viewerId, configurationKey])}
            rowNotes={rowNotes}
            overrides={props.overrides}
            disabled={props.pending}
            namePlaceholder="OPENAI_API_KEY"
            emptyLabel={variablesEmptyLabel(personal)}
            staleRefusal={props.staleRefusal}
            onCommit={props.onCommit}
            onDelete={props.onDelete}
          />
        </div>
      </>
    </SettingsGroup>
  );
}

const VARIABLE_NOTES = { kind: "variable" } as const;

function TransientSaveLiveStatus(props: {
  readonly pending: boolean;
  readonly saved: boolean;
  readonly label: string;
}) {
  let text: string | null = null;
  if (props.pending) {
    text = `${props.label} saving`;
  } else if (props.saved) {
    text = `${props.label} saved`;
  }
  return (
    <span className="sr-only" role="status" aria-live="polite">
      {text}
    </span>
  );
}

function TransientSaveIndicator(props: {
  readonly pending: boolean;
  readonly saved: boolean;
  readonly testId: string;
}) {
  let indicator: ReactNode = null;
  if (props.pending) {
    indicator = (
      <AgentSpinningDots
        className={undefined}
        testId={props.testId}
        variant={undefined}
        tone="muted"
      />
    );
  } else if (props.saved) {
    indicator = (
      <Check aria-hidden className="size-3.5 text-[var(--term-ansi-green)]" />
    );
  }
  return indicator;
}

function ShellCardSkeleton() {
  return (
    <div className="space-y-3">
      <div className="h-20 animate-pulse rounded-md bg-foreground/10" />
      <div className="h-9 animate-pulse rounded-md bg-foreground/10" />
    </div>
  );
}

function pendingOnAnotherOs(
  pending: PendingItemWrite | null,
  os: EnvironmentOs,
  items: readonly ConfigurationItem[] | undefined,
): PendingItemWrite | null {
  if (pending === null || sameConfigurationOs(pending.write.os, os))
    return null;
  if (
    isAllOs(os) &&
    pending.write.kind === "variable" &&
    (pending.accepted !== null ||
      pending.write.original !== null ||
      items?.some((item) => sameConfigurationItemAddress(item, pending.write)))
  )
    return null;
  return pending;
}

function ServiceShellSettingsPanel(props: {
  readonly chooseHost: (hostId: string) => void;
}): ReactNode {
  const environmentId = useConfigurationEnvironmentId();
  const reachLine = useEnvironmentReachLine(null);
  const { hosts: overrideHosts, complete: hostsComplete } =
    useEnvironmentOverrideHostList();
  const overrideSummary = useHostOverridesSummaryReadQuery({
    environmentId,
    enabled: environmentId !== null,
  });
  const query = useConfigurationVariablesQuery();
  const read = useBoundedRead(query);
  const items = query.data;
  const [os, setOs] = useState<EnvironmentOs>("any");
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const outcome = (result: EnvironmentConfigurationItemWriteResponse): void =>
    setIssue(configurationWriteIssue(result));
  const writes = useConfigurationItemWrites(query, outcome);
  const pendingElsewhere = pendingOnAnotherOs(writes.pending, os, items);
  const shell =
    items?.find(
      (item) =>
        item.kind === "shell" &&
        item.key === "shell" &&
        sameConfigurationOs(item.os, os),
    ) ?? null;
  const shellDiffingIds = diffingHostIdsFor(overrideSummary.data, {
    kinds: ["shell"],
    exactKey: "shell",
    keyPrefix: null,
    keys: null,
    envOs: os,
  });
  const pickerOs = os === "any" ? null : os;
  return (
    <EnvironmentHostsCompleteContext.Provider value={hostsComplete}>
      <SettingsPanelShell
        title="Variables & shells"
        description={reachLine ?? <VariablesIntroduction />}
        scopeControl={
          overrideHosts.some(
            (host) => pickerOs === null || host.os === pickerOs,
          ) ? (
            <EditingScope shared hostName={null}>
              <HostScopeDropdown
                hosts={overrideHosts}
                os={pickerOs}
                selectedHostId={null}
                label="Choose host"
                onChoose={props.chooseHost}
              />
            </EditingScope>
          ) : null
        }
        bodyClassName="flex flex-col gap-4 overflow-visible rounded-none border-none bg-transparent"
      >
        <ConfigurationOsPicker value={os} onChange={setOs} />
        <ConfigurationWriteFeedback issue={issue} />
        {pendingElsewhere === null ? null : (
          <div className="flex flex-wrap items-baseline gap-x-1 text-ui-xs text-muted-foreground">
            <span>{OS_LABELS[pendingElsewhere.write.os ?? "any"]}: </span>
            <ConfigurationPendingWriteStatus
              write={
                pendingElsewhere.accepted === null
                  ? pendingElsewhere.write
                  : null
              }
            />
            <ConfigurationItemWriteStatus
              writes={writes}
              scope={(address) =>
                sameConfigurationItemAddress(address, pendingElsewhere.write)
              }
            />
          </div>
        )}
        {read.failed ? (
          <ConfigurationReadFailed
            page="variables and shells"
            onRetry={read.retry}
          />
        ) : null}
        {read.pending ? (
          <SettingsPageLoading>
            Loading variables &amp; shells…
          </SettingsPageLoading>
        ) : null}
        {items === undefined ? null : (
          <>
            <h2 className="text-ui-sm font-medium">Variables</h2>
            <ConfigurationVariableEditor
              items={items}
              kind="variable"
              os={os}
              providerId={null}
              writes={writes}
              renderDetails={(item) => {
                const rowDiffingIds = diffingHostIdsFor(overrideSummary.data, {
                  kinds: ["variable"],
                  exactKey: item.key,
                  keyPrefix: null,
                  keys: null,
                  envOs: item.os,
                });
                return (
                  <UsedByHostsLabel
                    hosts={overrideHosts}
                    diffingHostIds={
                      overrideSummary.data === undefined ? null : rowDiffingIds
                    }
                    row={{
                      os: item.os,
                      specificOses: specificOsesOf(items, "variable", item.key),
                    }}
                    className={undefined}
                  />
                );
              }}
            />
            <h2 className="text-ui-sm font-medium">Shell</h2>
            <ServiceShellAdapter
              key={`${os}:${shell?.revision ?? "new"}:${acceptedShell(writes, os) !== null}:${shellDraft(writes, os) !== null}`}
              item={shell}
              os={os}
              writes={writes}
            />
            {overrideHosts.length > 0 ? (
              <div>
                <UsedByHostsLabel
                  hosts={overrideHosts}
                  diffingHostIds={
                    overrideSummary.data === undefined ? null : shellDiffingIds
                  }
                  row={{
                    os,
                    specificOses: specificOsesOf(items, "shell", "shell"),
                  }}
                  className={undefined}
                />
              </div>
            ) : null}
          </>
        )}
      </SettingsPanelShell>
    </EnvironmentHostsCompleteContext.Provider>
  );
}

interface ShellValue {
  readonly path: string;
  readonly args: string[];
}

/**
 * The shell the editor shows: an accepted write's value (none after an
 * accepted remove), else the stored item's.
 */
function shownShell(
  item: ConfigurationItem | null,
  accepted: ConfigurationItemWrite | null,
): ShellValue {
  if (accepted?.action === "remove") return { path: "", args: [] };
  if (accepted !== null)
    return configurationShellValueSchema.parse(accepted.value);
  return item === null
    ? { path: "", args: [] }
    : configurationShellValueSchema.parse(item.value);
}

function acceptedShell(
  writes: ConfigurationItemWrites,
  os: EnvironmentOs,
): ConfigurationItemWrite | null {
  const pending = writes.pending;
  if (
    pending === null ||
    pending.accepted === null ||
    !sameConfigurationItemAddress(pending.write, {
      kind: "shell",
      key: "shell",
      os,
    })
  )
    return null;
  return pending.write;
}

function shellDraft(
  writes: ConfigurationItemWrites,
  os: EnvironmentOs,
): ConfigurationItemWrite | null {
  return configurationItemDraft(writes, { kind: "shell", key: "shell", os });
}

function ServiceShellAdapter(props: {
  readonly item: ConfigurationItem | null;
  readonly os: EnvironmentOs;
  readonly writes: ConfigurationItemWrites;
}): ReactNode {
  const canEdit = useCanEditConfiguration();
  const scope = shellWriteScope(props.os);
  const pending = pendingWriteInScope(props.writes, scope);
  const saved = shownShell(props.item, acceptedShell(props.writes, props.os));
  const draft = shellDraft(props.writes, props.os);
  const initial =
    draft === null ? saved : configurationShellValueSchema.parse(draft.value);
  const [path, setPath] = useState(initial.path);
  const [args, setArgs] = useState(initial.args);
  const update = (next: ShellValue): void => {
    setPath(next.path);
    setArgs(next.args);
    if (draft !== null)
      props.writes.updateDraft({
        ...draft,
        value: { path: next.path, args: next.args },
      });
  };
  const write = (action: "put" | "remove"): void => {
    void props.writes.write({
      kind: "shell",
      key: "shell",
      os: props.os,
      action,
      value: action === "put" ? { path, args } : { path: "", args: [] },
      original: props.item,
    });
  };
  return (
    <TerminalShellGroup
      kind="service"
      path={canEdit ? path : saved.path}
      args={canEdit ? args : saved.args}
      pending={props.writes.pending !== null}
      canEdit={canEdit}
      hasItem={props.item !== null}
      changed={
        path !== saved.path ||
        JSON.stringify(args) !== JSON.stringify(saved.args)
      }
      saving={pending?.accepted === null}
      status={
        <>
          <ConfigurationPendingWriteStatus
            write={pending?.accepted === null ? pending.write : null}
          />
          <ConfigurationItemWriteStatus writes={props.writes} scope={scope} />
          <ConfigurationItemWriteError
            failure={failureInScope(props.writes, scope)}
          />
        </>
      }
      onPath={(next) => update({ path: next, args })}
      onAddFlag={(flag) => update({ path, args: [...args, flag] })}
      onRemoveFlag={(index) =>
        update({ path, args: args.filter((_, i) => i !== index) })
      }
      onRemove={() => write("remove")}
      onCancel={() => {
        if (draft !== null) props.writes.discardDraft(draft);
        setPath(saved.path);
        setArgs(saved.args);
      }}
      onSave={() => write("put")}
    />
  );
}

function ServiceShellFields(props: ServiceShellEditor): ReactNode {
  const environmentName = useConfigurationName();
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border/60 p-3">
      {props.canEdit ? (
        <>
          <ShellProgramAndFlags
            kind="service"
            args={props.args}
            pending={props.pending}
            onAddFlag={props.onAddFlag}
            onRemoveFlag={props.onRemoveFlag}
            program={
              <Input
                aria-label="Shell path"
                placeholder="/bin/zsh"
                value={props.path}
                disabled={props.pending}
                onChange={(event) => props.onPath(event.target.value)}
              />
            }
          />
          {props.hasItem ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={props.pending}
              onClick={props.onRemove}
            >
              Remove
            </Button>
          ) : null}
        </>
      ) : (
        <p className="wrap-anywhere font-mono text-ui-sm">
          {props.hasItem
            ? [props.path, ...props.args].join(" ")
            : "No shell set."}
        </p>
      )}
      {props.status}
      {props.canEdit ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.pending}
            onClick={props.onCancel}
          >
            Reset
          </Button>
          <Button
            className="max-w-full min-w-0 shrink"
            type="button"
            size="sm"
            disabled={
              !props.changed || props.path.trim().length === 0 || props.pending
            }
            onClick={props.onSave}
          >
            <span className="truncate">Save for {environmentName}</span>
            {props.saving ? <MutedAgentSpinner /> : null}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
