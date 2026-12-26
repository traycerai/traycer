import { createContext, useContext, useState, type ReactNode } from "react";
import { SESSION_NAME_TEMPLATE_MAX_LENGTH } from "@traycer/protocol/config/session-name-template";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type {
  HostOverrideRow,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import { catalogTimeoutOptions } from "@/components/settings/panels/providers-catalog-timeout-options";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  OVERRIDE_WRITE_FAILED,
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import {
  ENVIRONMENT_ITEM_WRITE_FAILED,
  providerOptionsFromUnknown,
  readProviderOptions,
  usePutProviderEnvironmentItemMutation,
  type ProviderOptionsValue,
} from "@/hooks/environment/use-provider-environment-items";
import { useEnvironmentHostOverridesOfKindQuery } from "@/hooks/environment/use-host-overrides-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { useConfigurationName } from "./team-pick-label";
import { HostValueSource, UseDefaultButton } from "./host-value-source";
import { HostsDifferMenu, type DifferingHost } from "./hosts-differ-menu";
import {
  EnvironmentHostsCompleteContext,
  firstByHostId,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";

/** The timeout all of a host's providers share, unless one has its own. */
const SAME_FOR_ALL_LABEL = "Same for all providers (60 s)";

const NATIVE_SUBAGENTS_PROVIDERS: ReadonlySet<ProviderId> = new Set([
  "claude-code",
  "codex",
  "antigravity",
]);

const NATIVE_MEMORY_PROVIDERS: ReadonlySet<ProviderId> = new Set([
  "claude-code",
  "codex",
]);

type ProviderOptionKey = keyof ProviderOptionsValue;
type SwitchOptionKey = Exclude<
  ProviderOptionKey,
  "claudeSessionNameTemplate" | "catalogProbeTimeoutSeconds"
>;
type OptionAction = ProviderOptionKey | "next";
type OptionWrite = OptionAction | `reset:${ProviderOptionKey}`;
type ResetOption = (key: ProviderOptionKey) => Promise<boolean>;
type WriteOptions = (
  action: OptionAction,
  patch: Partial<ProviderOptionsValue>,
) => Promise<boolean>;

const OPTION_KEYS: readonly ProviderOptionKey[] = [
  "nativeSubagents",
  "nativeMemory",
  "claudeArtifacts",
  "claudeAgentLaunchNativeMemory",
  "claudeAgentLaunchLeanSkills",
  "claudeSessionNameTemplate",
  "catalogProbeTimeoutSeconds",
];

function stripUndefinedFields(
  value: ProviderOptionsValue,
): ProviderOptionsValue {
  const entries: [string, unknown][] = [];
  for (const key of OPTION_KEYS) {
    // Absent and null are the same on the wire: the key is not sent.
    // A cleared template and "Same for all providers" both omit their key.
    const val: unknown = value[key];
    if (val === undefined || val === null) continue;
    entries.push([key, val]);
  }
  return Object.fromEntries(entries);
}

function omitOptionKeys(
  value: ProviderOptionsValue,
  keysToRemove: readonly ProviderOptionKey[],
): ProviderOptionsValue {
  const removeSet = new Set<ProviderOptionKey>(keysToRemove);
  const entries: [string, unknown][] = [];
  for (const key of OPTION_KEYS) {
    if (removeSet.has(key)) continue;
    const val: unknown = value[key];
    if (val === undefined || val === null) continue;
    entries.push([key, val]);
  }
  return Object.fromEntries(entries);
}

/** What a switch reads when no value is stored. */
const SWITCH_DEFAULTS: Readonly<Record<SwitchOptionKey, boolean>> = {
  nativeSubagents: true,
  nativeMemory: true,
  claudeArtifacts: true,
  claudeAgentLaunchNativeMemory: true,
  claudeAgentLaunchLeanSkills: false,
};

function isSwitchOption(key: ProviderOptionKey): key is SwitchOptionKey {
  return (
    key !== "claudeSessionNameTemplate" && key !== "catalogProbeTimeoutSeconds"
  );
}

/**
 * A host value set back to what the environment says stops overriding it,
 * so later environment changes reach this host again.
 */
function withoutValuesMatchingEnvironment(
  next: ProviderOptionsValue,
  written: Partial<ProviderOptionsValue>,
  environment: ProviderOptionsValue,
): ProviderOptionsValue {
  const matching = OPTION_KEYS.filter((key) => {
    if (written[key] === undefined) return false;
    return isSwitchOption(key)
      ? written[key] === (environment[key] ?? SWITCH_DEFAULTS[key])
      : written[key] === environment[key];
  });
  return matching.length === 0 ? next : omitOptionKeys(next, matching);
}

function parseOverrideOptions(
  row: HostOverrideRow | null,
): ProviderOptionsValue {
  if (row === null) return {};
  return providerOptionsFromUnknown(row.value) ?? {};
}

function hostOverrideIssue(
  answer: HostOverrideWriteAnswer,
): ConfigurationWriteIssue {
  switch (answer.outcome) {
    case "saved":
      return null;
    case "conflict":
      return { kind: "conflict", changedBy: null };
    case "forbidden":
      return { kind: "forbidden" };
    case "host_not_bound":
      return { kind: "refused", line: OVERRIDE_WRITE_FAILED };
  }
}

export type CloudProviderOptionsMode =
  | {
      readonly kind: "environment";
      readonly hosts: readonly EnvironmentOverrideHost[];
      /** Opens one host's options; null when no host can be opened. */
      readonly onOpenHost: ((hostId: string) => void) | null;
    }
  | {
      readonly kind: "host";
      readonly hostId: string;
      readonly hostDisplayName: string;
      readonly environmentName: string;
      readonly overrideRow: HostOverrideRow | null;
    };

export interface CloudProviderOptionsGroupsProps {
  readonly environmentId: string;
  readonly providerId: ProviderId;
  readonly items: readonly ConfigurationItem[];
  readonly canEdit: boolean;
  readonly mode: CloudProviderOptionsMode;
}

const OPTION_NAMES: Readonly<Record<ProviderOptionKey, string>> = {
  nativeSubagents: "Allow native subagents",
  nativeMemory: "Use this provider’s memories",
  claudeArtifacts: "Allow Claude artifacts",
  claudeAgentLaunchNativeMemory:
    "Use memories in agents started by another agent",
  claudeAgentLaunchLeanSkills:
    "Use a shorter skill list in agents started by another agent",
  claudeSessionNameTemplate: "Session name template",
  catalogProbeTimeoutSeconds: "Model list timeout",
};

interface OptionsView {
  readonly mode: CloudProviderOptionsMode;
  readonly canEdit: boolean;
  readonly pending: OptionWrite | null;
  readonly environment: ProviderOptionsValue;
  /** The host's own values; empty on the Environment view. */
  readonly host: ProviderOptionsValue;
  /** What the view shows: the host's values over the environment's. */
  readonly effective: ProviderOptionsValue;
  /** Per option, the hosts whose value differs from the environment's. */
  readonly differing: ReadonlyMap<ProviderOptionKey, readonly DifferingHost[]>;
  readonly write: WriteOptions;
  readonly reset: ResetOption;
}

const NO_DIFFERING_HOSTS: OptionsView["differing"] = new Map();

const OptionsViewContext = createContext<OptionsView | null>(null);

function useOptionsView(): OptionsView {
  const view = useContext(OptionsViewContext);
  if (view === null) throw new Error("A provider option row needs its view");
  return view;
}

/**
 * What an option amounts to: the stored value, or a switch's default. Null is
 * no template, or the timeout shared by all providers, which a stored 60 s is
 * not: it stays when the shared one changes.
 */
function optionValue(
  key: ProviderOptionKey,
  value: ProviderOptionsValue,
): boolean | number | string | null {
  if (isSwitchOption(key)) return value[key] ?? SWITCH_DEFAULTS[key];
  return value[key] ?? null;
}

function describeOption(
  key: ProviderOptionKey,
  value: ProviderOptionsValue,
): string {
  const effective = optionValue(key, value);
  if (typeof effective === "boolean") return effective ? "On" : "Off";
  if (typeof effective === "number") return `${effective} s`;
  if (effective !== null) return effective;
  return key === "claudeSessionNameTemplate" ? "Not set" : SAME_FOR_ALL_LABEL;
}

/** A host that stores the environment's own value is not a difference. */
function differingHostsByOption(args: {
  readonly rows: readonly HostOverrideRow[];
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly harnessId: string;
  readonly environment: ProviderOptionsValue;
}): ReadonlyMap<ProviderOptionKey, readonly DifferingHost[]> {
  const optionsByHost = new Map<string, ProviderOptionsValue>();
  for (const row of args.rows) {
    if (row.kind !== "provider_options" || row.key !== args.harnessId) continue;
    optionsByHost.set(row.hostId, parseOverrideOptions(row));
  }
  const byKey = new Map<ProviderOptionKey, DifferingHost[]>();
  for (const host of firstByHostId(args.hosts).values()) {
    const options = optionsByHost.get(host.hostId);
    if (options === undefined) continue;
    for (const key of OPTION_KEYS) {
      if (options[key] === undefined) continue;
      if (optionValue(key, options) === optionValue(key, args.environment)) {
        continue;
      }
      const differing = byKey.get(key) ?? [];
      differing.push({
        host,
        // A switch's menu heading says the value for all of them.
        value: isSwitchOption(key) ? "" : describeOption(key, options),
      });
      byKey.set(key, differing);
    }
  }
  return byKey;
}

/** Hosts that differ on a switch all have the environment's opposite. */
function differingHeading(
  key: ProviderOptionKey,
  environment: ProviderOptionsValue,
): string {
  if (!isSwitchOption(key)) return "Different on these hosts";
  return describeOption(key, environment) === "On"
    ? "Off on these hosts"
    : "On for these hosts";
}

function resetConfirmLabel(args: {
  readonly option: ProviderOptionKey;
  readonly fallback: string;
  readonly hostName: string;
  readonly environmentName: string;
}): string | null {
  if (isSwitchOption(args.option)) {
    return `Turn ${args.fallback === "On" ? "on" : "off"} for ${args.hostName}`;
  }
  // A template is free text: the preview shows it, the button names whose it is.
  if (args.option === "claudeSessionNameTemplate") {
    return `Use ${args.environmentName}’s template on ${args.hostName}`;
  }
  if (args.fallback === SAME_FOR_ALL_LABEL) {
    return `Use the shared timeout on ${args.hostName}`;
  }
  return null;
}

function ResetToEnvironment(props: {
  readonly option: ProviderOptionKey;
  readonly hostName: string;
  readonly environmentName: string;
  readonly onReset: ResetOption;
}): ReactNode {
  const { option, hostName, environmentName } = props;
  const view = useOptionsView();
  const fallback = describeOption(option, view.environment);
  const mono = option === "claudeSessionNameTemplate";
  return (
    <>
      {view.pending === `reset:${option}` ? <MutedAgentSpinner /> : null}
      <UseDefaultButton
        hostName={hostName}
        environmentName={environmentName}
        settingName={OPTION_NAMES[option]}
        current={{ text: describeOption(option, view.effective), mono }}
        fallback={{ text: fallback, mono }}
        confirmLabel={resetConfirmLabel({
          option,
          fallback,
          hostName,
          environmentName,
        })}
        disabled={view.pending !== null}
        onConfirm={() => {
          void props.onReset(option);
        }}
      />
    </>
  );
}

/**
 * One option. It mentions hosts only where they matter: on the Environment
 * view when some differ, on a host's view when that host overrides it.
 */
function OptionRow(props: {
  readonly option: ProviderOptionKey;
  readonly row: SettingsRowDefinition;
  readonly status: string | undefined;
  readonly nested: boolean;
  readonly testId: string;
  readonly onReset: ResetOption;
  readonly control: ReactNode;
}): ReactNode {
  const { option } = props;
  const view = useOptionsView();
  const { mode } = view;
  const overridden = mode.kind === "host" && view.host[option] !== undefined;
  return (
    <SettingsRow
      row={props.row}
      status={props.status}
      nested={props.nested}
      dataTestId={props.testId}
      labelStatus={
        overridden ? (
          <HostValueSource
            kind="overridden"
            environmentName={mode.environmentName}
            className={undefined}
          />
        ) : null
      }
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {mode.kind === "environment" && mode.onOpenHost !== null ? (
            <HostsDifferMenu
              settingName={OPTION_NAMES[option]}
              heading={differingHeading(option, view.environment)}
              differing={view.differing.get(option) ?? []}
              onOpenHost={mode.onOpenHost}
            />
          ) : null}
          {overridden && view.canEdit ? (
            <ResetToEnvironment
              option={option}
              hostName={mode.hostDisplayName}
              environmentName={mode.environmentName}
              onReset={props.onReset}
            />
          ) : null}
          {props.control}
        </div>
      }
    />
  );
}

function SwitchOptionRow(props: {
  readonly option: SwitchOptionKey;
  readonly row: SettingsRowDefinition;
  readonly status: string | undefined;
  readonly nested: boolean;
  readonly ariaLabel: string;
  readonly testId: string;
  readonly patch: (checked: boolean) => Partial<ProviderOptionsValue>;
}): ReactNode {
  const { option } = props;
  const view = useOptionsView();
  return (
    <OptionRow
      option={option}
      row={props.row}
      status={props.status}
      nested={props.nested}
      testId={`${props.testId}-row`}
      onReset={view.reset}
      control={
        <>
          {view.pending === option ? <MutedAgentSpinner /> : null}
          <Switch
            checked={view.effective[option] ?? SWITCH_DEFAULTS[option]}
            disabled={view.pending !== null || !view.canEdit}
            aria-label={props.ariaLabel}
            data-testid={`${props.testId}-switch`}
            onCheckedChange={(checked) => {
              void view.write(option, props.patch(checked));
            }}
          />
        </>
      }
    />
  );
}

function AgentOptionRows(props: {
  readonly providerId: ProviderId;
}): ReactNode {
  const { providerId } = props;
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const claude = providerId === "claude-code";
  return (
    <>
      {NATIVE_SUBAGENTS_PROVIDERS.has(providerId) ? (
        <SwitchOptionRow
          option="nativeSubagents"
          row={PROVIDERS.definitions.agentOptionsNativeSubagents}
          status={
            providerId === "antigravity"
              ? "When off, accounts added in Traycer delegate through Traycer agents."
              : undefined
          }
          nested={false}
          ariaLabel={`Allow ${providerName}'s native subagents`}
          testId="cloud-provider-native-subagents"
          patch={(nativeSubagents) => ({ nativeSubagents })}
        />
      ) : null}
      {NATIVE_MEMORY_PROVIDERS.has(providerId) ? (
        <SwitchOptionRow
          option="nativeMemory"
          row={PROVIDERS.definitions.agentOptionsNativeMemory}
          status={undefined}
          nested={false}
          ariaLabel={`Use ${providerName}'s memories`}
          testId="cloud-provider-native-memory"
          patch={(nativeMemory) => ({ nativeMemory })}
        />
      ) : null}
      {claude ? (
        <>
          <SwitchOptionRow
            option="claudeAgentLaunchNativeMemory"
            row={PROVIDERS.definitions.agentOptionsLaunchMemory}
            status={undefined}
            nested
            ariaLabel={OPTION_NAMES.claudeAgentLaunchNativeMemory}
            testId="cloud-claude-launch-memory"
            patch={(claudeAgentLaunchNativeMemory) => ({
              claudeAgentLaunchNativeMemory,
            })}
          />
          <SwitchOptionRow
            option="claudeArtifacts"
            row={PROVIDERS.definitions.agentOptionsClaudeArtifacts}
            status={undefined}
            nested={false}
            ariaLabel={OPTION_NAMES.claudeArtifacts}
            testId="cloud-claude-artifacts"
            patch={(claudeArtifacts) => ({ claudeArtifacts })}
          />
          <SwitchOptionRow
            option="claudeAgentLaunchLeanSkills"
            row={PROVIDERS.definitions.agentOptionsLeanSkills}
            status={undefined}
            nested={false}
            ariaLabel={OPTION_NAMES.claudeAgentLaunchLeanSkills}
            testId="cloud-claude-launch-lean-skills"
            patch={(claudeAgentLaunchLeanSkills) => ({
              claudeAgentLaunchLeanSkills,
            })}
          />
        </>
      ) : null}
    </>
  );
}

function SessionNameTemplateRow(): ReactNode {
  const { mode, canEdit, pending, effective, write, reset } = useOptionsView();
  const effectiveTemplate = effective.claudeSessionNameTemplate ?? "";
  const environmentName = useConfigurationName();
  const target = mode.kind === "host" ? mode.hostDisplayName : environmentName;
  const [templateDraft, setTemplateDraft] = useState<string | null>(null);
  const displayedTemplate =
    templateDraft === null ? effectiveTemplate : templateDraft;
  const templateChanged =
    templateDraft !== null && templateDraft !== effectiveTemplate;
  const trimmed = displayedTemplate.trim();
  const emptyHostDraft = mode.kind === "host" && trimmed.length === 0;
  const clearingInherited = emptyHostDraft && effectiveTemplate.length > 0;
  const canSave = templateChanged && canEdit && !emptyHostDraft;
  const saving = pending === "claudeSessionNameTemplate";

  const saveTemplate = async (
    action: "claudeSessionNameTemplate" | "next",
  ): Promise<boolean> => {
    if (!canSave) return false;
    const ok = await write(action, {
      claudeSessionNameTemplate: trimmed.length === 0 ? undefined : trimmed,
    });
    if (ok) setTemplateDraft(null);
    return ok;
  };

  return (
    <OptionRow
      option="claudeSessionNameTemplate"
      row={PROVIDERS.definitions.sessionOptionsNameTemplate}
      status={undefined}
      nested={false}
      testId="cloud-claude-session-name-row"
      onReset={async (key) => {
        const ok = await reset(key);
        if (ok) setTemplateDraft(null);
        return ok;
      }}
      control={
        <>
          <Input
            type="text"
            value={displayedTemplate}
            onChange={(event) => setTemplateDraft(event.target.value)}
            maxLength={SESSION_NAME_TEMPLATE_MAX_LENGTH}
            placeholder={clearingInherited ? effectiveTemplate : "{task}"}
            aria-label={OPTION_NAMES.claudeSessionNameTemplate}
            autoComplete="off"
            spellCheck={false}
            disabled={pending !== null || !canEdit}
            size="sm"
            className="w-48 max-w-full"
            data-testid="cloud-claude-session-name-input"
          />
          {canSave ? (
            <>
              <Button
                className="max-w-full min-w-0 shrink"
                type="button"
                size="sm"
                disabled={pending !== null}
                aria-busy={saving}
                onClick={() => {
                  void saveTemplate("claudeSessionNameTemplate");
                }}
              >
                {saving ? <MutedAgentSpinner /> : null}
                <span className="truncate">Save for {target}</span>
              </Button>
              {mode.kind === "host" ? (
                <SaveAndNextButton
                  hasField={() => true}
                  disabled={pending !== null}
                  save={() => saveTemplate("next")}
                />
              ) : null}
            </>
          ) : null}
        </>
      }
    />
  );
}

const SAME_FOR_ALL = "same-for-all";

function ModelListTimeoutRow(): ReactNode {
  const view = useOptionsView();
  const { mode, canEdit, pending, effective, write } = view;
  const ownTimeout = effective.catalogProbeTimeoutSeconds ?? null;
  // A host that stores nothing follows the environment, so it cannot return to
  // the shared default while the environment sets a timeout of its own.
  const offersSameForAll =
    mode.kind === "environment" ||
    view.environment.catalogProbeTimeoutSeconds === undefined;
  return (
    <OptionRow
      option="catalogProbeTimeoutSeconds"
      row={PROVIDERS.definitions.sessionOptionsModelListTimeout}
      status={undefined}
      nested={false}
      testId="cloud-provider-model-list-timeout-row"
      onReset={view.reset}
      control={
        <>
          {pending === "catalogProbeTimeoutSeconds" ? (
            <MutedAgentSpinner />
          ) : null}
          <Select
            value={ownTimeout === null ? SAME_FOR_ALL : String(ownTimeout)}
            disabled={pending !== null || !canEdit}
            onValueChange={(value) => {
              void write("catalogProbeTimeoutSeconds", {
                catalogProbeTimeoutSeconds:
                  value === SAME_FOR_ALL ? undefined : Number(value),
              });
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label={OPTION_NAMES.catalogProbeTimeoutSeconds}
              data-testid="cloud-provider-model-list-timeout-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {offersSameForAll ? (
                <SelectItem value={SAME_FOR_ALL}>
                  {SAME_FOR_ALL_LABEL}
                </SelectItem>
              ) : null}
              {catalogTimeoutOptions(null, ownTimeout).map((option) => (
                <SelectItem key={option.seconds} value={String(option.seconds)}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      }
    />
  );
}

/**
 * The cloud-synced `provider_options` of one provider, as an Agents card and a
 * Sessions card. Needs no host connection, in both the Environment view and a
 * host's view of CLI & Args.
 */
export function CloudProviderOptionsGroups(
  props: CloudProviderOptionsGroupsProps,
): ReactNode {
  const { environmentId, providerId, items, canEdit, mode } = props;
  const harnessId = harnessIdOfProvider(providerId);
  const envRead = readProviderOptions(items, providerId);
  const envOptions = envRead.value;
  const hostOverrideRow = mode.kind === "host" ? mode.overrideRow : null;
  const hostOptions = parseOverrideOptions(hostOverrideRow);
  const effective: ProviderOptionsValue =
    mode.kind === "host" ? { ...envOptions, ...hostOptions } : envOptions;

  const putEnv = usePutProviderEnvironmentItemMutation();
  const putHost = usePutHostOverrideMutation();
  const deleteHost = useDeleteHostOverrideMutation();
  const write = useWriteSlot<OptionWrite>();
  const pending = write.holder;
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);

  const putHostOptionsValue = async (
    hostId: string,
    nextValue: ProviderOptionsValue,
    revision: string | null,
  ): Promise<boolean> => {
    const answer = await putHost.mutateAsync({
      environmentId,
      hostId,
      kind: "provider_options",
      key: harnessId,
      value: nextValue,
      revision,
    });
    setIssue(hostOverrideIssue(answer));
    return answer.outcome === "saved";
  };

  const writeOptions: WriteOptions = async (action, patch) => {
    if (!canEdit) return false;
    const release = write.take(action);
    if (release === null) return false;
    setIssue(null);
    const failedLine =
      mode.kind === "host"
        ? OVERRIDE_WRITE_FAILED
        : ENVIRONMENT_ITEM_WRITE_FAILED;
    try {
      if (mode.kind === "environment") {
        const answer = await putEnv.mutateAsync({
          environmentId,
          kind: "provider_options",
          key: harnessId,
          value: stripUndefinedFields({ ...envOptions, ...patch }),
          revision: envRead.item?.revision ?? null,
        });
        const next = configurationWriteIssue(answer);
        setIssue(
          answer.outcome === "saved" || next !== null
            ? next
            : { kind: "refused", line: failedLine },
        );
        return answer.outcome === "saved";
      }
      const next = withoutValuesMatchingEnvironment(
        stripUndefinedFields({ ...hostOptions, ...patch }),
        patch,
        envOptions,
      );
      if (Object.keys(next).length > 0) {
        return await putHostOptionsValue(
          mode.hostId,
          next,
          hostOverrideRow?.revision ?? null,
        );
      }
      if (hostOverrideRow === null) return true;
      const answer = await deleteHost.mutateAsync({
        environmentId,
        hostId: mode.hostId,
        kind: "provider_options",
        key: harnessId,
        revision: hostOverrideRow.revision,
      });
      setIssue(hostOverrideIssue(answer));
      return answer.outcome === "saved";
    } catch {
      setIssue({ kind: "refused", line: failedLine });
      return false;
    } finally {
      release();
    }
  };

  const resetHostOption: ResetOption = async (key) => {
    if (!canEdit || mode.kind !== "host" || hostOverrideRow === null) {
      return false;
    }
    const release = write.take(`reset:${key}`);
    if (release === null) return false;
    setIssue(null);
    try {
      const remaining = omitOptionKeys(hostOptions, [key]);
      if (Object.keys(remaining).length > 0) {
        return await putHostOptionsValue(
          mode.hostId,
          remaining,
          hostOverrideRow.revision,
        );
      }
      const answer = await deleteHost.mutateAsync({
        environmentId,
        hostId: mode.hostId,
        kind: "provider_options",
        key: harnessId,
        revision: hostOverrideRow.revision,
      });
      setIssue(hostOverrideIssue(answer));
      return answer.outcome === "saved";
    } catch {
      setIssue({ kind: "refused", line: OVERRIDE_WRITE_FAILED });
      return false;
    } finally {
      release();
    }
  };

  const hostRows = useEnvironmentHostOverridesOfKindQuery({
    environmentId,
    kind: "provider_options",
    enabled: mode.kind === "environment",
  }).data;
  const environmentHosts = mode.kind === "environment" ? mode.hosts : null;
  const hostsComplete = useContext(EnvironmentHostsCompleteContext);
  // Until both lists are complete, the count would be too low.
  const differing =
    environmentHosts === null || !hostsComplete || hostRows === undefined
      ? NO_DIFFERING_HOSTS
      : differingHostsByOption({
          rows: hostRows,
          hosts: environmentHosts,
          harnessId,
          environment: envOptions,
        });

  return (
    <OptionsViewContext.Provider
      value={{
        mode,
        canEdit,
        pending,
        environment: envOptions,
        host: hostOptions,
        effective,
        differing,
        write: writeOptions,
        reset: resetHostOption,
      }}
    >
      <div className="flex flex-col gap-4" data-testid="cloud-provider-options">
        <ConfigurationWriteFeedback issue={issue} />
        {NATIVE_SUBAGENTS_PROVIDERS.has(providerId) ||
        NATIVE_MEMORY_PROVIDERS.has(providerId) ? (
          <SettingsGroup
            group={PROVIDERS.definitions.agentOptions}
            showTitle
            tone="default"
            dataTestId="cloud-provider-agents-group"
            fill={false}
          >
            <AgentOptionRows providerId={providerId} />
          </SettingsGroup>
        ) : null}
        <SettingsGroup
          group={PROVIDERS.definitions.sessionOptions}
          showTitle
          tone="default"
          dataTestId="cloud-provider-sessions-group"
          fill={false}
        >
          {providerId === "claude-code" ? <SessionNameTemplateRow /> : null}
          <ModelListTimeoutRow />
        </SettingsGroup>
      </div>
    </OptionsViewContext.Provider>
  );
}
