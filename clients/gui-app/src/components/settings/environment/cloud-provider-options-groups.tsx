import { useId, useState, type ReactNode } from "react";
import { SESSION_NAME_TEMPLATE_MAX_LENGTH } from "@traycer/protocol/config/session-name-template";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type {
  HostOverrideRow,
  HostOverrideSummaryHostRead,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import { SettingsSegmentedControl } from "@/components/settings/controls/settings-segmented-control";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import { catalogTimeoutOptions } from "@/components/settings/panels/providers-catalog-timeout-options";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { useWriteSlot } from "@/hooks/use-write-slot";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import { cn } from "@/lib/utils";
import type { HostPageReturn } from "@/stores/settings/hosts-page-store";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { DiffersOnLink } from "./environment-host-controls";
import {
  diffingHostIdsFor,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";

const DEFAULT_TIMEOUT_SECONDS = 60;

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
type OptionAction = ProviderOptionKey | "sameForAll" | "next";
type OptionWrite = OptionAction | `reset:${ProviderOptionKey}`;
type ResetKeys = readonly [ProviderOptionKey, ...ProviderOptionKey[]];
type ResetOptions = (keys: ResetKeys) => Promise<boolean>;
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
    // A cleared template and "Same for all" both omit their key.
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
      readonly summary: readonly HostOverrideSummaryHostRead[] | undefined;
      readonly returnTo: HostPageReturn;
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

function OptionGroupFrame(props: {
  readonly overridden: boolean;
  readonly providerName: string;
  readonly mode: CloudProviderOptionsMode;
  readonly canEdit: boolean;
  readonly pending: OptionWrite | null;
  readonly resetKeys: ResetKeys;
  readonly onReset: ResetOptions;
  readonly children: ReactNode;
}): ReactNode {
  const { overridden, providerName, mode, canEdit, pending } = props;
  const resetting = pending === `reset:${props.resetKeys[0]}`;
  const showHostBar = mode.kind === "host" && overridden;
  return (
    <div
      data-host-override-row={showHostBar ? "" : undefined}
      className={cn(showHostBar && "pl-3")}
    >
      {props.children}
      {mode.kind === "host" && overridden ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span data-host-override-only-tag="">
            {providerName} on {mode.hostDisplayName} only
          </span>
          {canEdit ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending !== null}
              aria-busy={resetting}
              onClick={() => {
                void props.onReset(props.resetKeys);
              }}
            >
              {resetting ? <MutedAgentSpinner /> : null}
              Use {mode.environmentName}&apos;s value
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function NativeToggleOptionGroups(props: {
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly effective: ProviderOptionsValue;
  readonly hostOptions: ProviderOptionsValue;
  readonly hasHostOverride: boolean;
  readonly mode: CloudProviderOptionsMode;
  readonly canEdit: boolean;
  readonly pending: OptionWrite | null;
  readonly writeOptions: WriteOptions;
  readonly onReset: ResetOptions;
}): ReactNode {
  const {
    providerId,
    providerName,
    effective,
    hostOptions,
    hasHostOverride,
    mode,
    canEdit,
    pending,
    writeOptions,
    onReset,
  } = props;
  const nativeSubagents = effective.nativeSubagents ?? true;
  const nativeMemory = effective.nativeMemory ?? true;
  const subagentsOverridden =
    hasHostOverride && hostOptions.nativeSubagents !== undefined;
  const memoryOverridden =
    hasHostOverride && hostOptions.nativeMemory !== undefined;

  return (
    <>
      {NATIVE_SUBAGENTS_PROVIDERS.has(providerId) ? (
        <OptionGroupFrame
          overridden={subagentsOverridden}
          providerName={providerName}
          mode={mode}
          canEdit={canEdit}
          pending={pending}
          resetKeys={["nativeSubagents"]}
          onReset={onReset}
        >
          <SettingsGroup
            group={PROVIDERS.definitions.nativeSubagents}
            showTitle
            tone="default"
            dataTestId="cloud-provider-native-subagents-group"
            fill={false}
          >
            <SettingsRow
              row={PROVIDERS.definitions.nativeSubagentsEnabled}
              status={
                providerId === "antigravity"
                  ? "When off, accounts added in Traycer use Traycer agents instead of native subagents."
                  : undefined
              }
              control={
                <div className="flex items-center gap-2">
                  {pending === "nativeSubagents" ? <MutedAgentSpinner /> : null}
                  <Switch
                    checked={nativeSubagents}
                    disabled={pending !== null || !canEdit}
                    aria-label={`Allow ${providerName}'s native subagents`}
                    data-testid="cloud-provider-native-subagents-switch"
                    onCheckedChange={(checked) => {
                      void writeOptions("nativeSubagents", {
                        nativeSubagents: checked,
                      });
                    }}
                  />
                </div>
              }
            />
          </SettingsGroup>
        </OptionGroupFrame>
      ) : null}

      {NATIVE_MEMORY_PROVIDERS.has(providerId) ? (
        <OptionGroupFrame
          overridden={memoryOverridden}
          providerName={providerName}
          mode={mode}
          canEdit={canEdit}
          pending={pending}
          resetKeys={["nativeMemory"]}
          onReset={onReset}
        >
          <SettingsGroup
            group={PROVIDERS.definitions.nativeMemory}
            showTitle
            tone="default"
            dataTestId="cloud-provider-native-memory-group"
            fill={false}
          >
            <SettingsRow
              row={PROVIDERS.definitions.nativeMemoryEnabled}
              control={
                <div className="flex items-center gap-2">
                  {pending === "nativeMemory" ? <MutedAgentSpinner /> : null}
                  <Switch
                    checked={nativeMemory}
                    disabled={pending !== null || !canEdit}
                    aria-label={`Use ${providerName}'s memories`}
                    data-testid="cloud-provider-native-memory-switch"
                    onCheckedChange={(checked) => {
                      void writeOptions("nativeMemory", {
                        nativeMemory: checked,
                      });
                    }}
                  />
                </div>
              }
            />
          </SettingsGroup>
        </OptionGroupFrame>
      ) : null}
    </>
  );
}

function ClaudeSessionNameOptionGroup(props: {
  readonly effectiveTemplate: string;
  readonly overridden: boolean;
  readonly providerName: string;
  readonly mode: CloudProviderOptionsMode;
  readonly canEdit: boolean;
  readonly pending: OptionWrite | null;
  readonly writeOptions: WriteOptions;
  readonly onReset: ResetOptions;
}): ReactNode {
  const { effectiveTemplate, mode, canEdit, pending, writeOptions } = props;
  const sessionTemplateInputId = useId();
  const [templateDraft, setTemplateDraft] = useState<string | null>(null);
  const displayedTemplate =
    templateDraft === null ? effectiveTemplate : templateDraft;
  const templateChanged =
    templateDraft !== null && templateDraft !== effectiveTemplate;
  const trimmed = displayedTemplate.trim();
  const emptyHostDraft =
    mode.kind === "host" && !props.overridden && trimmed.length === 0;
  const clearingInherited = emptyHostDraft && effectiveTemplate.length > 0;
  const canSave = templateChanged && canEdit && !emptyHostDraft;
  const saving = pending === "claudeSessionNameTemplate";

  const saveTemplate = async (
    action: "claudeSessionNameTemplate" | "next",
  ): Promise<boolean> => {
    if (!canSave) return false;
    const ok = await writeOptions(action, {
      claudeSessionNameTemplate: trimmed.length === 0 ? undefined : trimmed,
    });
    if (ok) setTemplateDraft(null);
    return ok;
  };

  return (
    <OptionGroupFrame
      overridden={props.overridden}
      providerName={props.providerName}
      mode={mode}
      canEdit={canEdit}
      pending={pending}
      resetKeys={["claudeSessionNameTemplate"]}
      onReset={async (keys) => {
        const ok = await props.onReset(keys);
        if (ok) setTemplateDraft(null);
        return ok;
      }}
    >
      <SettingsGroup
        group={PROVIDERS.definitions.sessionName}
        showTitle
        tone="default"
        dataTestId="cloud-claude-session-name-group"
        fill={false}
      >
        <SettingsRow
          row={PROVIDERS.definitions.sessionNameTemplate}
          status={
            clearingInherited
              ? "This host inherits the environment’s template. Enter a template to override it."
              : undefined
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={sessionTemplateInputId}
                type="text"
                value={displayedTemplate}
                onChange={(event) => setTemplateDraft(event.target.value)}
                maxLength={SESSION_NAME_TEMPLATE_MAX_LENGTH}
                placeholder={clearingInherited ? effectiveTemplate : "{task}"}
                aria-label="Session name template"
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
                    type="button"
                    size="sm"
                    disabled={pending !== null}
                    aria-busy={saving}
                    onClick={() => {
                      void saveTemplate("claudeSessionNameTemplate");
                    }}
                  >
                    {saving ? <MutedAgentSpinner /> : null}
                    Save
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
            </div>
          }
        />
      </SettingsGroup>
    </OptionGroupFrame>
  );
}

function ClaudeOnlyOptionsGroups(props: {
  readonly effective: ProviderOptionsValue;
  readonly hostOptions: ProviderOptionsValue;
  readonly hasHostOverride: boolean;
  readonly providerName: string;
  readonly mode: CloudProviderOptionsMode;
  readonly canEdit: boolean;
  readonly pending: OptionWrite | null;
  readonly writeOptions: WriteOptions;
  readonly onReset: ResetOptions;
}): ReactNode {
  const {
    effective,
    hostOptions,
    hasHostOverride,
    providerName,
    mode,
    canEdit,
    pending,
    writeOptions,
    onReset,
  } = props;

  const claudeArtifacts = effective.claudeArtifacts ?? true;
  const launchNativeMemory = effective.claudeAgentLaunchNativeMemory ?? true;
  const launchLeanSkills = effective.claudeAgentLaunchLeanSkills ?? false;
  const artifactsOverridden =
    hasHostOverride && hostOptions.claudeArtifacts !== undefined;
  const launchOverridden =
    hasHostOverride &&
    (hostOptions.claudeAgentLaunchNativeMemory !== undefined ||
      hostOptions.claudeAgentLaunchLeanSkills !== undefined);
  const sessionOverridden =
    hasHostOverride && hostOptions.claudeSessionNameTemplate !== undefined;

  return (
    <>
      <OptionGroupFrame
        overridden={artifactsOverridden}
        providerName={providerName}
        mode={mode}
        canEdit={canEdit}
        pending={pending}
        resetKeys={["claudeArtifacts"]}
        onReset={onReset}
      >
        <SettingsGroup
          group={PROVIDERS.definitions.claudeArtifacts}
          showTitle
          tone="default"
          dataTestId="cloud-claude-artifacts-group"
          fill={false}
        >
          <SettingsRow
            row={PROVIDERS.definitions.claudeArtifactsAllowed}
            control={
              <div className="flex items-center gap-2">
                {pending === "claudeArtifacts" ? <MutedAgentSpinner /> : null}
                <Switch
                  checked={claudeArtifacts}
                  disabled={pending !== null || !canEdit}
                  aria-label={
                    PROVIDERS.definitions.claudeArtifactsAllowed.label
                  }
                  data-testid="cloud-claude-artifacts-switch"
                  onCheckedChange={(checked) => {
                    void writeOptions("claudeArtifacts", {
                      claudeArtifacts: checked,
                    });
                  }}
                />
              </div>
            }
          />
        </SettingsGroup>
      </OptionGroupFrame>

      <OptionGroupFrame
        overridden={launchOverridden}
        providerName={providerName}
        mode={mode}
        canEdit={canEdit}
        pending={pending}
        resetKeys={[
          "claudeAgentLaunchNativeMemory",
          "claudeAgentLaunchLeanSkills",
        ]}
        onReset={onReset}
      >
        <SettingsGroup
          group={PROVIDERS.definitions.claudeAgentLaunch}
          showTitle
          tone="default"
          dataTestId="cloud-claude-agent-launch-group"
          fill={false}
        >
          <SettingsRow
            row={PROVIDERS.definitions.claudeAgentLaunchNativeMemory}
            control={
              <div className="flex items-center gap-2">
                {pending === "claudeAgentLaunchNativeMemory" ? (
                  <MutedAgentSpinner />
                ) : null}
                <Switch
                  checked={launchNativeMemory}
                  disabled={pending !== null || !canEdit}
                  aria-label={
                    PROVIDERS.definitions.claudeAgentLaunchNativeMemory.label
                  }
                  data-testid="cloud-claude-launch-memory-switch"
                  onCheckedChange={(checked) => {
                    void writeOptions("claudeAgentLaunchNativeMemory", {
                      claudeAgentLaunchNativeMemory: checked,
                    });
                  }}
                />
              </div>
            }
          />
          <SettingsRow
            row={PROVIDERS.definitions.claudeAgentLaunchLeanSkills}
            control={
              <div className="flex items-center gap-2">
                {pending === "claudeAgentLaunchLeanSkills" ? (
                  <MutedAgentSpinner />
                ) : null}
                <Switch
                  checked={launchLeanSkills}
                  disabled={pending !== null || !canEdit}
                  aria-label={
                    PROVIDERS.definitions.claudeAgentLaunchLeanSkills.label
                  }
                  data-testid="cloud-claude-launch-lean-skills-switch"
                  onCheckedChange={(checked) => {
                    void writeOptions("claudeAgentLaunchLeanSkills", {
                      claudeAgentLaunchLeanSkills: checked,
                    });
                  }}
                />
              </div>
            }
          />
        </SettingsGroup>
      </OptionGroupFrame>

      <ClaudeSessionNameOptionGroup
        effectiveTemplate={effective.claudeSessionNameTemplate ?? ""}
        overridden={sessionOverridden}
        providerName={providerName}
        mode={mode}
        canEdit={canEdit}
        pending={pending}
        writeOptions={writeOptions}
        onReset={onReset}
      />
    </>
  );
}

function ModelListTimeoutGroup(props: {
  readonly customTimeout: number | null;
  readonly environmentTimeout: number | undefined;
  readonly overridden: boolean;
  readonly providerName: string;
  readonly mode: CloudProviderOptionsMode;
  readonly canEdit: boolean;
  readonly pending: OptionWrite | null;
  readonly writeOptions: WriteOptions;
  readonly onReset: ResetOptions;
}): ReactNode {
  const { customTimeout, canEdit, pending, writeOptions } = props;
  const sameForAll = customTimeout === null;
  // Omitting a host field inherits the environment's timeout. There is no
  // separate wire value for bypassing it in favour of the shared default.
  const environmentTimeout =
    props.mode.kind === "host" ? props.environmentTimeout : undefined;
  let timeoutStatus: string | undefined;
  if (environmentTimeout !== undefined) {
    timeoutStatus = props.overridden
      ? `Resetting uses the environment’s ${environmentTimeout} s timeout.`
      : `Inherited from the environment (${environmentTimeout} s).`;
  }
  const shownTimeout = customTimeout ?? DEFAULT_TIMEOUT_SECONDS;
  const timeoutOptions = catalogTimeoutOptions(null, shownTimeout);

  return (
    <OptionGroupFrame
      overridden={props.overridden}
      providerName={props.providerName}
      mode={props.mode}
      canEdit={canEdit}
      pending={pending}
      resetKeys={["catalogProbeTimeoutSeconds"]}
      onReset={props.onReset}
    >
      <SettingsGroup
        group={PROVIDERS.definitions.modelList}
        showTitle
        tone="default"
        dataTestId="cloud-provider-model-list-group"
        fill={false}
      >
        <SettingsRow
          row={PROVIDERS.definitions.modelListTimeout}
          control={
            <div className="flex items-center gap-2">
              {pending === "catalogProbeTimeoutSeconds" ? (
                <MutedAgentSpinner />
              ) : null}
              <SettingsSegmentedControl
                value={String(shownTimeout)}
                options={timeoutOptions.map((opt) => ({
                  value: String(opt.seconds),
                  label: opt.label,
                }))}
                disabled={pending !== null || !canEdit || sameForAll}
                ariaLabel="Model list timeout"
                onChange={(value) => {
                  const parsed = Number.parseInt(value, 10);
                  if (!Number.isFinite(parsed) || parsed <= 0) return;
                  void writeOptions("catalogProbeTimeoutSeconds", {
                    catalogProbeTimeoutSeconds: parsed,
                  });
                }}
              />
            </div>
          }
        />
        <SettingsRow
          row={PROVIDERS.definitions.modelListSameForAll}
          status={timeoutStatus}
          control={
            <div className="flex items-center gap-2">
              {pending === "sameForAll" ? <MutedAgentSpinner /> : null}
              <Switch
                checked={sameForAll}
                disabled={
                  pending !== null ||
                  !canEdit ||
                  environmentTimeout !== undefined
                }
                aria-label="Same for all providers"
                data-testid="cloud-provider-timeout-same-for-all"
                onCheckedChange={(checked) => {
                  void writeOptions("sameForAll", {
                    catalogProbeTimeoutSeconds: checked
                      ? undefined
                      : shownTimeout,
                  });
                }}
              />
            </div>
          }
        />
      </SettingsGroup>
    </OptionGroupFrame>
  );
}

/**
 * All 6 cloud-synced `provider_options` groups (`Native subagents`,
 * `Provider memories`, `Claude artifacts`, `Agents started by another agent`,
 * `Session name`, `Model list`), working with zero host RPCs in both
 * Environment `Providers ▸ CLI & Args` and Host `Providers ▸ CLI & Args`.
 */
export function CloudProviderOptionsGroups(
  props: CloudProviderOptionsGroupsProps,
): ReactNode {
  const { environmentId, providerId, items, canEdit, mode } = props;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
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
      return await putHostOptionsValue(
        mode.hostId,
        stripUndefinedFields({ ...hostOptions, ...patch }),
        hostOverrideRow?.revision ?? null,
      );
    } catch {
      setIssue({ kind: "refused", line: failedLine });
      return false;
    } finally {
      release();
    }
  };

  const resetHostOptions: ResetOptions = async (keys) => {
    if (!canEdit || mode.kind !== "host" || hostOverrideRow === null) {
      return false;
    }
    const release = write.take(`reset:${keys[0]}`);
    if (release === null) return false;
    setIssue(null);
    try {
      const remaining = omitOptionKeys(hostOptions, keys);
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

  const diffingIds =
    mode.kind === "environment"
      ? diffingHostIdsFor(mode.summary, {
          kinds: ["provider_options"],
          exactKey: harnessId,
          keyPrefix: null,
          keys: null,
          envOs: null,
        })
      : [];

  const hasHostOverride = mode.kind === "host" && hostOverrideRow !== null;
  const timeoutOverridden =
    hasHostOverride && hostOptions.catalogProbeTimeoutSeconds !== undefined;

  return (
    <div className="flex flex-col gap-4" data-testid="cloud-provider-options">
      <ConfigurationWriteFeedback issue={issue} />
      {mode.kind === "environment" && diffingIds.length > 0 ? (
        <div className="flex items-center">
          <DiffersOnLink
            hosts={mode.hosts}
            diffingHostIds={diffingIds}
            tab="providers"
            providerId={providerId}
            segment="cli"
            focusKey="provider_options"
            returnTo={mode.returnTo}
            hostFilterLabel={`${providerName} · CLI & Args`}
            className={undefined}
          />
        </div>
      ) : null}

      <NativeToggleOptionGroups
        providerId={providerId}
        providerName={providerName}
        effective={effective}
        hostOptions={hostOptions}
        hasHostOverride={hasHostOverride}
        mode={mode}
        canEdit={canEdit}
        pending={pending}
        writeOptions={writeOptions}
        onReset={resetHostOptions}
      />

      {providerId === "claude-code" ? (
        <ClaudeOnlyOptionsGroups
          effective={effective}
          hostOptions={hostOptions}
          hasHostOverride={hasHostOverride}
          providerName={providerName}
          mode={mode}
          canEdit={canEdit}
          pending={pending}
          writeOptions={writeOptions}
          onReset={resetHostOptions}
        />
      ) : null}

      <ModelListTimeoutGroup
        customTimeout={effective.catalogProbeTimeoutSeconds ?? null}
        environmentTimeout={envOptions.catalogProbeTimeoutSeconds}
        overridden={timeoutOverridden}
        providerName={providerName}
        mode={mode}
        canEdit={canEdit}
        pending={pending}
        writeOptions={writeOptions}
        onReset={resetHostOptions}
      />
    </div>
  );
}
