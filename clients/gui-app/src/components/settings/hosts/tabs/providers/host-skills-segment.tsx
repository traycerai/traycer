import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { Plus } from "lucide-react";
import { z } from "zod";
import type {
  HostOverridePut,
  HostOverrideRow,
} from "@traycer-clients/shared/environment/host-overrides";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import type {
  ProviderNativeAccountSelector,
  ProviderNativeScope,
  ProviderSkill,
} from "@traycer/protocol/host/provider-native-schemas";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { TeamReadRetry } from "@/components/settings/environment/team-read-failed";
import { HostReadFailure } from "@/components/settings/host-scope/host-scope-gate";
import { AntigravityAccountScopeBar } from "@/components/settings/panels/antigravity-account-scope-bar";
import {
  antigravityAccountKey,
  type AntigravityAccountSelection,
  type AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";
import { isSharedFolderSkill } from "@/components/settings/panels/provider-skill-composer-model";
import { skillRemovability } from "@/components/settings/panels/provider-skill-removable";
import {
  SKILL_CONFLICT_LABEL,
  skillSourceLabel,
} from "@/components/settings/panels/provider-skill-source-badge";
import {
  personalRemoveText,
  usePersonalEntryApplied,
} from "@/components/settings/personal/personal-page-context";
import { registerSettingsEscapeConsumer } from "@/components/settings/settings-escape-consumers";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import {
  readSkillProviderToggle,
  skillProviderToggleValueSchema,
} from "@/hooks/environment/use-provider-environment-items";
import { useOneConfigurationWrite } from "@/hooks/environment/use-one-configuration-write";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import {
  type HostQueryResult,
  useHostMutation,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";
import {
  isProviderNativeRpcError,
  mapNativeMutateToSkillsMutate,
  mapProvidersListToSkills,
  type SkillsListData,
} from "@/hooks/providers/native-response-map";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import {
  isNativeSkillsListQueryKey,
  nativeSkillsListParams,
  providersNativeQueryKeys,
} from "@/lib/query-keys/providers-native-query-keys";
import {
  builtInIdOf,
  type ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import { cn } from "@/lib/utils";
import type { HostLiveReadiness } from "./use-host-live-readiness";

const hostSkillValueSchema = z.object({
  enabled: z.boolean().optional(),
  description: z.string().optional(),
});

const ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE =
  "This account uses the legacy Antigravity server runtime, so its skills are read-only here. Re-authenticate this account on the CLI runtime in Profiles to add or edit skills.";

interface FolderSkillRemoveSelection {
  readonly skill: ProviderSkill;
  readonly personal: boolean;
}

type FolderSkillIdentity = Pick<ProviderSkill, "name" | "path" | "source">;

const SKILL_REMOVE_FAILED = "Couldn't remove this skill.";

function resolveEffectiveSkillToggle(
  overrideRow: HostOverrideRow | null,
  envDefaultEnabled: boolean | null,
): boolean {
  if (overrideRow !== null) {
    const parsed = skillProviderToggleValueSchema.safeParse(overrideRow.value);
    if (parsed.success) return parsed.data.enabled;
  }
  return envDefaultEnabled ?? true;
}

function resolveHostRunsEnvironments(
  isCloudHost: boolean,
  negotiatedEnvStatus: unknown,
): boolean | null {
  if (isCloudHost) return true;
  if (negotiatedEnvStatus === null) return null;
  return negotiatedEnvStatus !== false;
}

function removeSkillDescription(
  target: FolderSkillRemoveSelection | null,
): string {
  if (target === null) return "";
  if (target.personal) return personalRemoveText(target.skill.name);
  if (target.skill.source === "shared") {
    return `Delete “${target.skill.name}” from disk? Removing a shared skill removes it for every provider. Its folder and SKILL.md are removed from ${target.skill.path}.`;
  }
  return `Delete “${target.skill.name}” from disk? Its folder and SKILL.md are removed from ${target.skill.path}.`;
}

function resolveSkillsMutateRequiredVersion(args: {
  readonly requiresAccountFloor: boolean;
  readonly environmentId: string | null;
}) {
  if (args.requiresAccountFloor) {
    return ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION;
  }
  if (args.environmentId !== null) {
    return {
      method: "providers.nativeMutate" as const,
      version: { major: 1 as const, minor: 4 as const },
    };
  }
  return null;
}

function useFolderSkillAccess(
  skill: ProviderSkill | null,
  providerId: ProviderId,
  hostRunsEnvironments: boolean | null,
  removeScopes: readonly ProviderNativeScope[],
) {
  const personal = usePersonalEntryApplied(
    "skills",
    providerId === "antigravity" ? null : (skill?.name ?? null),
    "global",
  );
  const canRemove =
    skill !== null &&
    (hostRunsEnvironments === false ||
      personal ||
      !isSharedFolderSkill(skill)) &&
    skillRemovability({
      removeScopes,
      source: skill.source,
      effectiveScope: "global",
      conflict: skill.conflict === true,
    }).kind === "removable";
  return { personal, canRemove };
}

function useFolderSkillRemoveController(args: {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly readiness: HostLiveReadiness;
  readonly account: ProviderNativeAccountSelector | null;
  readonly listId: string;
  readonly hostRunsEnvironments: boolean | null;
  readonly removeScopes: readonly ProviderNativeScope[];
  readonly requiresAccountFloor: boolean;
}) {
  const { environmentId, hostId, providerId, canEdit, readiness, account } =
    args;
  const queryClient = useQueryClient();
  const [removeTarget, setRemoveTarget] =
    useState<FolderSkillRemoveSelection | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const access = useFolderSkillAccess(
    removeTarget?.skill ?? null,
    providerId,
    args.hostRunsEnvironments,
    args.removeScopes,
  );
  const mayRemove = useLiveFlag(
    access.canRemove && access.personal === removeTarget?.personal,
  );
  const refusal = (pressed: FolderSkillIdentity): string | null => {
    const list = queryClient
      .getQueryCache()
      .get<SkillsListData>(args.listId)?.state;
    if (list?.data?.readOnly === true)
      return ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE;
    if (!mayRemove() || list?.status !== "success") return SKILL_REMOVE_FAILED;
    const current = list.data?.skills.find(
      (skill) =>
        skill.name === pressed.name &&
        skill.path === pressed.path &&
        skill.source === pressed.source,
    );
    return current === undefined || current.conflict === true
      ? SKILL_REMOVE_FAILED
      : null;
  };
  const client = readiness.liveReadable ? readiness.client : null;
  const listParams = {
    providerId,
    scope: "global" as const,
    workspaceRoot: null,
    account,
  };
  const mutation = useHostMutation<
    HostRpcRegistry,
    "providers.nativeMutate",
    string,
    FolderSkillIdentity
  >({
    client,
    method: "providers.nativeMutate",
    mapVariables: (skill) => {
      const reason = refusal(skill);
      if (reason !== null) throw new Error(reason);
      if (environmentId !== null)
        cloudVerdictPreflight("providers.nativeMutate")();
      return {
        providerId,
        executableWriteGrant: null,
        expectedEnvironmentId: environmentId,
        ...(account !== null ? { account } : {}),
        mutation: {
          kind: "skills",
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: skill.name, path: skill.path },
        },
      };
    },
    requiredHostMethodVersion: () => resolveSkillsMutateRequiredVersion(args),
    options: {
      mutationKey: providersMutationKeys.skillsMutate(),
      onMutate: () => client?.getActiveHostId() ?? hostId,
      onSuccess: (response, _skill, targetHostId) => {
        const data = mapNativeMutateToSkillsMutate({ response });
        if (data.kind !== "skills") return;
        queryClient.setQueryData<SkillsListData>(
          providersNativeQueryKeys.skillsList(targetHostId, listParams),
          (prev) => ({ ...prev, skills: data.skills }),
        );
        const hostPrefix = providersNativeQueryKeys.base(targetHostId);
        void queryClient.invalidateQueries({
          predicate: (query) =>
            hostPrefix.every((part, idx) => query.queryKey[idx] === part) &&
            isNativeSkillsListQueryKey(query.queryKey),
        });
      },
      onError: (error, _skill, targetHostId) => {
        if (
          isProviderNativeRpcError(error) &&
          error.nativeCode === "environment_mismatch"
        ) {
          void queryClient.invalidateQueries({
            predicate: (query) =>
              hostQueryKeys.matchesMethodOnAnyHost(
                query.queryKey,
                "environment.host.list",
              ),
          });
        } else if (targetHostId !== undefined) {
          void queryClient.invalidateQueries({
            queryKey: providersNativeQueryKeys.skillsList(
              targetHostId,
              listParams,
            ),
            exact: true,
          });
        }
        setRemoveError(
          error instanceof HostMethodVersionUnsatisfiedError
            ? "Removing skills needs an updated host."
            : error.message,
        );
      },
      onSettled: () => setRemoveTarget(null),
    },
  });
  const remove = useOneConfigurationWrite(mutation, SKILL_REMOVE_FAILED);
  const confirmRemove = (): void => {
    if (removeTarget === null) return;
    const reason = refusal(removeTarget.skill);
    if (reason !== null) {
      setRemoveError(reason);
      setRemoveTarget(null);
      return;
    }
    setRemoveError(null);
    const { name, path, source } = removeTarget.skill;
    remove.mutate({ name, path, source });
  };

  return {
    activeDialogTarget: canEdit && client !== null ? removeTarget : null,
    removingPath: remove.isPending ? remove.variables.path : null,
    removeError,
    setRemoveError,
    setRemoveTarget,
    confirmRemove,
  };
}

function EnvSkillHostCard(props: {
  readonly skill: ListedSkill;
  readonly suffix: string;
  readonly rowKeys: readonly string[];
  readonly isCloudHost: boolean;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrideRow: HostOverrideRow | null;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onRegisterRow: (
    keys: readonly string[],
    node: HTMLLIElement | null,
  ) => void;
  readonly onToggle: (checked: boolean) => void;
  readonly onReset: (revision: string) => void;
}): ReactNode {
  const { skill, isCloudHost, overrideRow, canEdit, pending } = props;
  const name = skill.inUse?.name ?? skill.builtIn?.name ?? skill.skillId;
  const description = skill.inUse?.description ?? "";
  const envToggle = readSkillProviderToggle(
    props.envItems,
    props.providerId,
    props.suffix,
  );
  const effectiveEnabled = resolveEffectiveSkillToggle(
    overrideRow,
    envToggle.enabled,
  );

  return (
    <li
      ref={(node) => props.onRegisterRow(props.rowKeys, node)}
      tabIndex={-1}
      data-host-override-row={overrideRow !== null ? "" : undefined}
      className={cn(
        "flex w-full flex-col gap-2 rounded-lg border border-border/60 px-3 py-2.5",
        overrideRow !== null && "pl-4",
      )}
      data-testid={`host-skill-card-${skill.skillId}`}
    >
      <div className="flex w-full items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {name}
          </span>
          {description.length > 0 ? (
            <span className="truncate text-ui-xs text-muted-foreground">
              {description}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge variant="secondary" size="xs">
            {isCloudHost ? props.environmentName : "Local"}
          </Badge>
          <Switch
            checked={effectiveEnabled}
            disabled={!canEdit || pending || !isCloudHost}
            aria-label={`${name} for ${props.providerName} on ${props.hostDisplayName}`}
            onCheckedChange={props.onToggle}
          />
        </div>
      </div>
      {overrideRow !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <span data-host-override-only-tag="">
            {props.providerName} on {props.hostDisplayName} only
          </span>
          {canEdit && isCloudHost ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => props.onReset(overrideRow.revision)}
            >
              Use {props.environmentName}&apos;s value
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function AddedSkillHostCard(props: {
  readonly row: HostOverrideRow;
  readonly prefix: string;
  readonly isCloudHost: boolean;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onRegisterRow: (
    keys: readonly string[],
    node: HTMLLIElement | null,
  ) => void;
  readonly onToggle: (
    checked: boolean,
    existing: z.infer<typeof hostSkillValueSchema>,
  ) => void;
  readonly onRemove: () => void;
}): ReactNode {
  const { row, isCloudHost, canEdit, pending } = props;
  const name = row.key.slice(props.prefix.length);
  const parsed = hostSkillValueSchema.safeParse(row.value);
  const existingData = parsed.success ? parsed.data : {};
  const enabled = existingData.enabled ?? true;
  const rowKeys = [name, row.key];

  return (
    <li
      ref={(node) => props.onRegisterRow(rowKeys, node)}
      tabIndex={-1}
      data-host-override-row=""
      className="flex w-full flex-col gap-2 rounded-lg border border-border/60 py-2.5 pr-3 pl-4"
    >
      <div className="flex w-full items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {name}
          </span>
          <span className="truncate text-ui-xs text-muted-foreground">
            In {props.providerName}&apos;s skills folder
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge variant="secondary" size="xs">
            {props.providerName}
          </Badge>
          <Switch
            checked={enabled}
            disabled={!canEdit || pending || !isCloudHost}
            aria-label={`${name} for ${props.providerName} on ${props.hostDisplayName}`}
            onCheckedChange={(checked) => props.onToggle(checked, existingData)}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span data-host-override-only-tag="">
          {props.providerName} on {props.hostDisplayName} only
        </span>
        {canEdit && isCloudHost ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={props.onRemove}
          >
            Remove
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function LocalFolderSkillHostCard(props: {
  readonly skill: ProviderSkill;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly isCloudHost: boolean;
  readonly hostRunsEnvironments: boolean | null;
  readonly removeScopes: readonly ProviderNativeScope[];
  readonly removePending: boolean;
  readonly onRequestRemove: (skill: ProviderSkill, isPersonal: boolean) => void;
}): ReactNode {
  const { skill, isCloudHost, providerName, hostDisplayName } = props;
  const { personal, canRemove: canRemoveHere } = useFolderSkillAccess(
    skill,
    props.providerId,
    props.hostRunsEnvironments,
    props.removeScopes,
  );
  const badgeText = isCloudHost
    ? skillSourceLabel(skill.source, providerName, false)
    : "Local";

  return (
    <li
      data-host-override-row={isCloudHost ? "" : undefined}
      className={cn(
        "flex w-full flex-col gap-2 rounded-lg border border-border/60 px-3 py-2.5",
        isCloudHost && "pl-4",
      )}
      data-testid={`host-local-skill-${skill.name}`}
    >
      <div className="flex w-full items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {skill.name}
          </span>
          <span className="truncate text-ui-xs text-muted-foreground">
            {skill.description ?? `In ${providerName}'s skills folder`}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {skill.conflict === true ? (
            <Badge variant="outline" size="xs">
              {SKILL_CONFLICT_LABEL}
            </Badge>
          ) : null}
          <Badge variant="secondary" size="xs">
            {badgeText}
          </Badge>
        </div>
      </div>
      {isCloudHost || canRemoveHere ? (
        <div className="flex flex-wrap items-center gap-2">
          {isCloudHost ? (
            <span data-host-override-only-tag="">
              {providerName} on {hostDisplayName} only
            </span>
          ) : null}
          {canRemoveHere ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={props.removePending}
              aria-label={`Remove ${skill.name}`}
              onClick={() => props.onRequestRemove(skill, personal)}
            >
              {props.removePending ? <MutedAgentSpinner /> : null}
              Remove
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function HostSkillInlineAddForm(props: {
  readonly addName: string;
  readonly pending: boolean;
  readonly onChange: (value: string) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef(props.onCancel);
  useEffect(() => {
    cancelRef.current = props.onCancel;
  }, [props.onCancel]);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    const unregister = registerSettingsEscapeConsumer(() => {
      const panel = containerRef.current;
      if (panel === null || !panel.contains(document.activeElement)) {
        return false;
      }
      cancelRef.current();
      return true;
    });
    const panel = containerRef.current;
    if (panel === null) return unregister;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        cancelRef.current();
      }
    };
    panel.addEventListener("keydown", handleKeyDown);
    return () => {
      panel.removeEventListener("keydown", handleKeyDown);
      unregister();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="flex items-center gap-2 rounded-lg border border-border/60 p-3"
    >
      <Input
        ref={inputRef}
        value={props.addName}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") props.onCommit();
        }}
        placeholder="Name"
        aria-label="Skill name"
        size="sm"
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1"
      />
      <Button
        type="button"
        size="sm"
        disabled={props.pending || props.addName.trim().length === 0}
        onClick={props.onCommit}
      >
        Add
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={props.onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function HostSkillAddSection(props: {
  readonly isCloudHost: boolean;
  readonly canEdit: boolean;
  readonly locked: boolean;
  readonly adding: boolean;
  readonly addName: string;
  readonly offlineNote: string | null;
  readonly onStartAdd: () => void;
  readonly onNameChange: (value: string) => void;
  readonly onCommit: () => void;
  readonly onCloseDraft: () => void;
}): ReactNode {
  const addTriggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-xs text-muted-foreground">
          Applies to every folder on this host.
        </p>
        <Button
          ref={addTriggerRef}
          type="button"
          variant={props.isCloudHost ? "outline" : "default"}
          size="sm"
          disabled={!props.canEdit || props.locked}
          data-testid="host-add-skill-button"
          onClick={props.onStartAdd}
        >
          <Plus className="size-3.5" aria-hidden />
          Add skill
        </Button>
      </div>

      {props.offlineNote !== null ? (
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="host-skills-offline-note"
        >
          {props.offlineNote}
        </p>
      ) : null}

      {props.adding ? (
        <HostSkillInlineAddForm
          addName={props.addName}
          pending={props.locked}
          onChange={props.onNameChange}
          onCommit={props.onCommit}
          onCancel={() => {
            props.onCloseDraft();
            queueMicrotask(() => addTriggerRef.current?.focus());
          }}
        />
      ) : null}
    </>
  );
}

function resolveEnvSkillKeys(
  skill: ListedSkill,
  toggleOverrideBySuffix: ReadonlyMap<string, HostOverrideRow>,
): { readonly suffix: string; readonly rowKeys: readonly string[] } {
  const storeSuffix = `store:${skill.skillId}`;
  const builtInId = skill.builtIn === null ? null : builtInIdOf(skill.builtIn);
  const builtInSuffix = builtInId === null ? null : `builtin:${builtInId}`;
  const suffix =
    !toggleOverrideBySuffix.has(storeSuffix) &&
    builtInSuffix !== null &&
    toggleOverrideBySuffix.has(builtInSuffix)
      ? builtInSuffix
      : storeSuffix;
  const name = skill.inUse?.name ?? skill.builtIn?.name ?? skill.skillId;
  const rowKeys =
    builtInId !== null && builtInSuffix !== null
      ? [storeSuffix, skill.skillId, name, builtInSuffix, builtInId]
      : [storeSuffix, skill.skillId, name];
  return { suffix, rowKeys };
}

function HostSkillsCombinedList(props: {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly isCloudHost: boolean;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly prefix: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly envItems: readonly ConfigurationItem[];
  readonly envSkills: readonly ListedSkill[];
  readonly addedSkills: readonly HostOverrideRow[];
  readonly localFolderSkills: readonly ProviderSkill[];
  readonly toggleOverrideBySuffix: ReadonlyMap<string, HostOverrideRow>;
  readonly hostRunsEnvironments: boolean | null;
  readonly removeScopes: readonly ProviderNativeScope[];
  readonly removingPath: string | null;
  readonly onRegisterRow: (
    keys: readonly string[],
    node: HTMLLIElement | null,
  ) => void;
  readonly onPutOverride: ReturnTypePutMutation["mutate"];
  readonly onDeleteOverride: ReturnTypeDeleteMutation["mutate"];
  readonly onRequestRemoveFolderSkill: (
    skill: ProviderSkill,
    isPersonal: boolean,
  ) => void;
}): ReactNode {
  const { environmentId, hostId, prefix } = props;
  return (
    <ul className="flex w-full flex-col gap-2">
      {props.envSkills.map((skill) => {
        const { suffix, rowKeys } = resolveEnvSkillKeys(
          skill,
          props.toggleOverrideBySuffix,
        );
        const overrideRow = props.toggleOverrideBySuffix.get(suffix) ?? null;
        return (
          <EnvSkillHostCard
            key={skill.skillId}
            skill={skill}
            suffix={suffix}
            rowKeys={rowKeys}
            isCloudHost={props.isCloudHost}
            providerId={props.providerId}
            providerName={props.providerName}
            hostDisplayName={props.hostDisplayName}
            environmentName={props.environmentName}
            envItems={props.envItems}
            overrideRow={overrideRow}
            canEdit={props.canEdit}
            pending={props.pending}
            onRegisterRow={props.onRegisterRow}
            onToggle={(checked) => {
              if (environmentId === null) return;
              props.onPutOverride({
                environmentId,
                hostId,
                kind: "skill_provider_toggle",
                key: `${prefix}${suffix}`,
                value: { enabled: checked },
                revision: overrideRow?.revision ?? null,
              });
            }}
            onReset={(revision) => {
              if (environmentId === null) return;
              props.onDeleteOverride({
                environmentId,
                hostId,
                kind: "skill_provider_toggle",
                key: `${prefix}${suffix}`,
                revision,
              });
            }}
          />
        );
      })}

      {props.addedSkills.map((row) => (
        <AddedSkillHostCard
          key={`added:${row.key}`}
          row={row}
          prefix={prefix}
          isCloudHost={props.isCloudHost}
          providerName={props.providerName}
          hostDisplayName={props.hostDisplayName}
          canEdit={props.canEdit}
          pending={props.pending}
          onRegisterRow={props.onRegisterRow}
          onToggle={(checked, existing) => {
            if (environmentId === null) return;
            props.onPutOverride({
              environmentId,
              hostId,
              kind: "host_skill",
              key: row.key,
              value: { ...existing, enabled: checked },
              revision: row.revision,
            });
          }}
          onRemove={() => {
            if (environmentId === null) return;
            props.onDeleteOverride({
              environmentId,
              hostId,
              kind: "host_skill",
              key: row.key,
              revision: row.revision,
            });
          }}
        />
      ))}

      {props.localFolderSkills.map((skill) => (
        <LocalFolderSkillHostCard
          key={`local:${skill.source}:${skill.path}`}
          skill={skill}
          providerId={props.providerId}
          providerName={props.providerName}
          hostDisplayName={props.hostDisplayName}
          isCloudHost={props.isCloudHost}
          hostRunsEnvironments={props.hostRunsEnvironments}
          removeScopes={props.removeScopes}
          removePending={props.removingPath === skill.path}
          onRequestRemove={props.onRequestRemoveFolderSkill}
        />
      ))}
    </ul>
  );
}

interface ReturnTypePutMutation {
  readonly mutate: (args: {
    readonly environmentId: string;
    readonly hostId: string;
    readonly kind: "skill_provider_toggle" | "host_skill";
    readonly key: string;
    readonly value: HostOverridePut["value"];
    readonly revision: string | null;
  }) => void;
}

interface ReturnTypeDeleteMutation {
  readonly mutate: (args: {
    readonly environmentId: string;
    readonly hostId: string;
    readonly kind: "skill_provider_toggle" | "host_skill";
    readonly key: string;
    readonly revision: string;
  }) => void;
}

function useHostLocalFolderSkills(args: {
  readonly readiness: HostLiveReadiness;
  readonly providerId: ProviderId;
  readonly account: ProviderNativeAccountSelector | null;
  readonly enabled: boolean;
  readonly requiresAccountFloor: boolean;
}) {
  return useHostQueryWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    SkillsListData
  >({
    cacheKeyIdentity: ["providers", "native", "skills"],
    client: args.readiness.client,
    method: "providers.list",
    params: nativeSkillsListParams({
      providerId: args.providerId,
      scope: "global",
      workspaceRoot: null,
      account: args.account,
    }),
    requiredHostMethodVersion: () =>
      args.requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null,
    mapResponse: ({ response }) => mapProvidersListToSkills({ response }),
    options: {
      enabled: args.enabled,
      staleTime: 30_000,
      poll: false,
    },
  });
}

function resolveTargetSkillKey(
  focusKey: string | null,
  prefix: string,
): string | null {
  if (focusKey === null) return null;
  return focusKey.startsWith(prefix) ? focusKey.slice(prefix.length) : focusKey;
}

function useHostSkillsFocusEffect(args: {
  readonly focusKey: string | null;
  readonly overridesReady: boolean;
  readonly prefix: string;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly envSkills: readonly ListedSkill[];
  readonly addedSkills: readonly HostOverrideRow[];
  readonly rowRefs: React.RefObject<Map<string, HTMLLIElement>>;
}): void {
  const {
    focusKey,
    overridesReady,
    prefix,
    hostId,
    providerId,
    envSkills,
    addedSkills,
    rowRefs,
  } = args;
  const lastFocusedSignatureRef = useRef<string | null>(null);
  const targetSkillKey = resolveTargetSkillKey(focusKey, prefix);

  useEffect(() => {
    if (targetSkillKey === null) {
      lastFocusedSignatureRef.current = null;
      return;
    }
    if (!overridesReady) return;
    const signature = `${hostId}\0${providerId}\0${targetSkillKey}`;
    if (lastFocusedSignatureRef.current === signature) return;
    const rowNode = rowRefs.current.get(targetSkillKey);
    if (rowNode !== undefined) {
      lastFocusedSignatureRef.current = signature;
      rowNode.scrollIntoView({ block: "nearest" });
      const control =
        rowNode.querySelector<HTMLElement>("[role='switch']:not(:disabled)") ??
        rowNode;
      control.focus();
    }
  }, [
    addedSkills,
    envSkills,
    hostId,
    overridesReady,
    providerId,
    rowRefs,
    targetSkillKey,
  ]);
}

interface HostSkillsSegmentProps {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly focusKey: string | null;
  readonly overridesReady: boolean;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
  readonly readiness: HostLiveReadiness;
  readonly liveState: ProviderCliState | null;
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}

/**
 * Full-width combined Host Skills cards:
 * - Environment Skill Store skills (cloud-authoritative, works offline/suspended)
 * - Host-added `host_skill` overrides (cloud-authoritative)
 * - Live local provider-folder skills (ONLY when host is online/awake, zero wakes!)
 */
export function HostSkillsSegment(props: HostSkillsSegmentProps): ReactNode {
  const accountScopeKey = antigravityAccountKey(props.antigravityContext);
  return (
    <HostSkillsSegmentBody
      key={`${props.environmentId ?? ""}\0${props.hostId}\0${props.providerId}\0${accountScopeKey}`}
      {...props}
    />
  );
}

function resolveSkillsAccountAccess(
  providerId: ProviderId,
  antigravitySelection: AntigravityAccountSelection | null,
) {
  const account = antigravitySelection?.account ?? null;
  const requiresAccount = providerId === "antigravity";
  const accountReady = !requiresAccount || account !== null;
  const requiresAccountFloor = account !== null || requiresAccount;
  return { account, accountReady, requiresAccountFloor };
}

function useFolderSkillsController(
  props: HostSkillsSegmentProps,
  hostRunsEnvironments: boolean | null,
) {
  const {
    readiness,
    providerId,
    environmentId,
    hostId,
    liveState,
    canEdit,
    antigravitySelection,
  } = props;
  const { account, accountReady, requiresAccountFloor } =
    resolveSkillsAccountAccess(providerId, antigravitySelection);

  // A local list can be available before the provider advertises its scopes.
  const skillScopes = liveState?.nativeCapabilities.skills?.actionScopes;
  const canListFolderSkills =
    readiness.liveReadable &&
    readiness.client !== null &&
    accountReady &&
    skillScopes?.list.includes("global") !== false;
  const localSkills = useHostLocalFolderSkills({
    readiness,
    providerId,
    account,
    enabled: canListFolderSkills,
    requiresAccountFloor,
  });
  const query = canListFolderSkills ? localSkills : null;
  const data = query?.data;
  const accountReadOnly = data?.readOnly === true;
  const removeScopes =
    canEdit &&
    data !== undefined &&
    !accountReadOnly &&
    skillScopes !== undefined
      ? skillScopes.remove
      : [];

  const folderRemove = useFolderSkillRemoveController({
    environmentId,
    hostId,
    providerId,
    canEdit,
    readiness,
    account,
    listId: localSkills.entryHash,
    hostRunsEnvironments,
    removeScopes,
    requiresAccountFloor,
  });

  return {
    folderRemove,
    removeScopes,
    query,
    skills: data?.skills ?? [],
  };
}

function FolderSkillsReadStatus({
  query,
}: {
  readonly query: HostQueryResult<SkillsListData> | null;
}): ReactNode {
  if (query === null) return null;
  if (query.isPending) {
    return (
      <div role="status" aria-label="Loading folder skills">
        <MutedAgentSpinner />
      </div>
    );
  }
  if (!query.isError) return null;
  return (
    <p
      role="status"
      className="flex flex-wrap items-baseline gap-x-1 text-ui-sm text-muted-foreground"
    >
      <HostReadFailure scope="picked" form="line" error={query.error}>
        Couldn&apos;t load folder skills.
      </HostReadFailure>
      <TeamReadRetry onRetry={() => void query.refetch()} />
    </p>
  );
}

function HostSkillsSegmentBody(props: HostSkillsSegmentProps): ReactNode {
  const {
    environmentId,
    hostId,
    hostDisplayName,
    environmentName,
    providerId,
    canEdit,
    focusKey,
    overridesReady,
    envItems,
    overrides,
    readiness,
    antigravityContext,
    antigravitySelection,
  } = props;
  const isCloudHost = environmentId !== null;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const prefix = `${harnessId}:`;

  const envSkillsQuery = useSkillListQuery(environmentId);
  const negotiatedEnvStatus = useHostNegotiatedMethodVersion(
    readiness.liveReadable ? readiness.client : null,
    "environment.status",
  );
  const hostRunsEnvironments = resolveHostRunsEnvironments(
    isCloudHost,
    negotiatedEnvStatus,
  );
  const { folderRemove, removeScopes, query, skills } =
    useFolderSkillsController(props, hostRunsEnvironments);
  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const pending = putOverride.isPending || deleteOverride.isPending;

  const [draft, setDraft] = useState<{ name: string } | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const registerRow = useCallback(
    (keys: readonly string[], node: HTMLLIElement | null): void => {
      for (const key of keys) {
        if (node !== null) rowRefs.current.set(key, node);
        else rowRefs.current.delete(key);
      }
    },
    [],
  );

  const toggleOverrideBySuffix = useMemo(() => {
    const map = new Map<string, HostOverrideRow>();
    for (const row of overrides) {
      if (row.kind === "skill_provider_toggle" && row.key.startsWith(prefix)) {
        map.set(row.key.slice(prefix.length), row);
      }
    }
    return map;
  }, [overrides, prefix]);

  const addedSkills = useMemo(
    () =>
      overrides
        .filter(
          (row) => row.kind === "host_skill" && row.key.startsWith(prefix),
        )
        .sort((a, b) => a.key.localeCompare(b.key)),
    [overrides, prefix],
  );

  const envSkills = (envSkillsQuery.data?.skills ?? []).filter(
    (skill) => skill.inUse !== null || skill.builtIn !== null,
  );

  useHostSkillsFocusEffect({
    focusKey,
    overridesReady,
    prefix,
    hostId,
    providerId,
    envSkills,
    addedSkills,
    rowRefs,
  });

  const commitAdd = (): void => {
    if (draft === null) return;
    const trimmed = draft.name.trim();
    if (!canEdit || environmentId === null || trimmed.length === 0) return;
    putOverride.mutate(
      {
        environmentId,
        hostId,
        kind: "host_skill",
        key: `${prefix}${trimmed}`,
        value: { enabled: true },
        revision: null,
      },
      {
        onSuccess: (answer) => {
          if (answer.outcome === "saved") {
            setDraft((current) => (current === draft ? null : current));
          }
        },
      },
    );
  };

  // Hoisted out of JSX so `react/jsx-no-leaked-render` never widens booleans to `boolean | null`.
  const dialogOpen = folderRemove.activeDialogTarget !== null;
  const dialogPending =
    folderRemove.activeDialogTarget !== null &&
    folderRemove.removingPath === folderRemove.activeDialogTarget.skill.path;

  return (
    <div className="flex flex-col gap-3" data-testid="host-skills-segment">
      {antigravityContext !== null && antigravitySelection !== null ? (
        <AntigravityAccountScopeBar
          context={antigravityContext}
          selection={antigravitySelection}
          surfaceLabel="skills"
          listOnly={!canEdit}
        />
      ) : null}

      <HostSkillAddSection
        isCloudHost={isCloudHost}
        canEdit={canEdit}
        locked={pending || !canEdit}
        adding={draft !== null}
        addName={draft?.name ?? ""}
        offlineNote={!readiness.liveReadable ? readiness.offlineNote : null}
        onStartAdd={() => setDraft((current) => current ?? { name: "" })}
        onNameChange={(name) => setDraft({ name })}
        onCommit={commitAdd}
        onCloseDraft={() => setDraft(null)}
      />

      <FolderSkillsReadStatus query={query} />

      {folderRemove.removeError !== null ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive"
        >
          {folderRemove.removeError}
        </div>
      ) : null}

      <HostSkillsCombinedList
        environmentId={environmentId}
        hostId={hostId}
        isCloudHost={isCloudHost}
        providerId={providerId}
        providerName={providerName}
        hostDisplayName={hostDisplayName}
        environmentName={environmentName}
        prefix={prefix}
        canEdit={canEdit}
        pending={pending}
        envItems={envItems}
        envSkills={envSkills}
        addedSkills={addedSkills}
        localFolderSkills={skills}
        toggleOverrideBySuffix={toggleOverrideBySuffix}
        hostRunsEnvironments={hostRunsEnvironments}
        removeScopes={removeScopes}
        removingPath={folderRemove.removingPath}
        onRegisterRow={registerRow}
        onPutOverride={putOverride.mutate}
        onDeleteOverride={deleteOverride.mutate}
        onRequestRemoveFolderSkill={(target, isPersonal) => {
          folderRemove.setRemoveError(null);
          folderRemove.setRemoveTarget({ skill: target, personal: isPersonal });
        }}
      />

      <ConfirmDestructiveDialog
        blockedReason={null}
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) folderRemove.setRemoveTarget(null);
        }}
        title="Remove skill"
        description={removeSkillDescription(folderRemove.activeDialogTarget)}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={dialogPending}
        onConfirm={folderRemove.confirmRemove}
      />
    </div>
  );
}
