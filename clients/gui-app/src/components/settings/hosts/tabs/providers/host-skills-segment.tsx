import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  queryOptions,
  skipToken,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  HostMethodVersionUnsatisfiedError,
  toHostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { Plus } from "lucide-react";
import { z } from "zod";
import type {
  HostOverridePut,
  HostOverrideRow,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION,
  SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type { EnvironmentBuiltInSkillsListResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  providerSkillRemovalIdSchema,
  type ProviderNativeAccountSelector,
  type ProviderNativeScope,
  type ProviderSkill,
} from "@traycer/protocol/host/provider-native-schemas";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  markRequestNotSent,
  negotiatedVersionMeetsRequirement,
  wasRequestNotSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import {
  TeamReadFailed,
  TeamReadRetry,
} from "@/components/settings/environment/team-read-failed";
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
  useHostQuery,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";
import {
  isProviderNativeRpcError,
  mapNativeMutateToSkillsMutate,
  mapProvidersListToSkills,
  type SkillsListData,
} from "@/hooks/providers/native-response-map";
import {
  useSkillListQuery,
  useSkillStoreViewer,
  type SkillListAnswer,
} from "@/hooks/skill-store/use-skill-store-reads";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  readNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import {
  hostQueryKeys,
  providersMutationKeys,
  skillStoreQueryKeys,
} from "@/lib/query-keys";
import {
  isNativeSkillsListQueryKey,
  nativeSkillsListParams,
  providersNativeQueryKeys,
} from "@/lib/query-keys/providers-native-query-keys";
import {
  builtInIdOf,
  keepsStoredText,
  type ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import { cn } from "@/lib/utils";
import {
  HostOverrideWriteNotice,
  type HostOverrideWriteFailure,
} from "./host-env-segment";
import type { HostLiveReadiness } from "./use-host-live-readiness";
import {
  HostValueSource,
  UseDefaultButton,
} from "@/components/settings/environment/host-value-source";

const hostSkillValueSchema = z.strictObject({
  enabled: z.boolean(),
  origin: z.enum(["folder", "added"]),
});

const ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE =
  "This account uses the legacy Antigravity server runtime, so its skills are read-only here. Re-authenticate this account on the CLI runtime in Profiles to add or edit skills.";

type VerifiedFolderSkill = ProviderSkill & { readonly removalId: string };

interface FolderSkillRemoveSelection {
  readonly listId: string;
  readonly listVersion: number;
  readonly skill: VerifiedFolderSkill;
  readonly personal: boolean;
}

type FolderSkillIdentity = Pick<
  VerifiedFolderSkill,
  "name" | "path" | "source" | "removalId"
>;

const SKILL_REMOVE_UPDATE = "Removing skills needs an updated host.";
const SKILL_REMOVE_UNVERIFIED = "Couldn't verify this folder for removal.";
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

function hasRemovalId(skill: ProviderSkill): skill is VerifiedFolderSkill {
  return providerSkillRemovalIdSchema.safeParse(skill.removalId).success;
}

function removalVersionIssue(
  list: NegotiatedMethodVersion,
  mutate: NegotiatedMethodVersion,
): string | null {
  if (list === false || mutate === false) return SKILL_REMOVE_UNVERIFIED;
  if (
    (list !== null &&
      !negotiatedVersionMeetsRequirement(
        list,
        SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION,
      )) ||
    (mutate !== null &&
      !negotiatedVersionMeetsRequirement(
        mutate,
        SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION,
      ))
  ) {
    return SKILL_REMOVE_UPDATE;
  }
  return list === null || mutate === null ? SKILL_REMOVE_UNVERIFIED : null;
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
}) {
  const { environmentId, hostId, providerId, canEdit, readiness, account } =
    args;
  const queryClient = useQueryClient();
  const client = readiness.liveReadable ? readiness.client : null;
  const versionIssue = removalVersionIssue(
    useHostNegotiatedMethodVersion(client, "providers.list"),
    useHostNegotiatedMethodVersion(client, "providers.nativeMutate"),
  );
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
  const currentVersionIssue = (): string | null => {
    if (client?.getActiveHostId() !== hostId) return SKILL_REMOVE_FAILED;
    return removalVersionIssue(
      readNegotiatedMethodVersion(hostId, "providers.list"),
      readNegotiatedMethodVersion(hostId, "providers.nativeMutate"),
    );
  };
  const settledList = () => {
    const list = queryClient
      .getQueryCache()
      .get<SkillsListData>(args.listId)?.state;
    return list?.status === "success" &&
      list.fetchStatus === "idle" &&
      !list.isInvalidated
      ? list
      : null;
  };
  const refusal = (pressed: FolderSkillIdentity): string | null => {
    const list = settledList();
    if (list?.data?.readOnly === true)
      return ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE;
    const issue = currentVersionIssue();
    if (issue !== null) return issue;
    // A confirmation belongs to one completed list read, even when a
    // subsequent listing reports the same folder identity.
    if (
      list === null ||
      !mayRemove() ||
      removeTarget === null ||
      args.listId !== removeTarget.listId ||
      list.dataUpdateCount !== removeTarget.listVersion
    ) {
      return SKILL_REMOVE_FAILED;
    }
    const current = list.data?.skills.find(
      (skill) =>
        skill.name === pressed.name &&
        skill.path === pressed.path &&
        skill.source === pressed.source &&
        skill.removalId === pressed.removalId,
    );
    return current === undefined || current.conflict === true
      ? SKILL_REMOVE_FAILED
      : null;
  };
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
      if (reason !== null) {
        throw markRequestNotSent(
          toHostRpcError(new Error(reason), "providers.nativeMutate"),
        );
      }
      if (environmentId !== null)
        cloudVerdictPreflight("providers.nativeMutate")();
      return {
        providerId,
        executableWriteGrant: null,
        expectedEnvironmentId: environmentId,
        expectedSkillRemovalId: skill.removalId,
        ...(account !== null ? { account } : {}),
        mutation: {
          kind: "skills",
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: skill.name, path: skill.path },
        },
      };
    },
    requiredHostMethodVersion: () => SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION,
    dispatchSignalFor: (skill) =>
      guardHostDispatch(AbortSignal.any([]), () => refusal(skill) === null),
    options: {
      mutationKey: providersMutationKeys.skillsMutate(),
      onMutate: () => client?.getActiveHostId() ?? hostId,
      onSuccess: async (response, _skill, targetHostId) => {
        const data = mapNativeMutateToSkillsMutate({ response });
        if (data.kind !== "skills") return;
        // Mutation responses omit removal IDs. Only a new list can authorize
        // the next removal, including for rows that appear unchanged.
        const hostPrefix = providersNativeQueryKeys.base(targetHostId);
        await queryClient.invalidateQueries({
          predicate: (query) =>
            hostPrefix.every((part, idx) => query.queryKey[idx] === part) &&
            isNativeSkillsListQueryKey(query.queryKey),
        });
      },
      onError: (error, _skill, targetHostId) => {
        if (error instanceof HostMethodVersionUnsatisfiedError) {
          setRemoveError(
            error.negotiated === null
              ? SKILL_REMOVE_UNVERIFIED
              : SKILL_REMOVE_UPDATE,
          );
          return;
        }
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
        } else if (targetHostId !== undefined && !wasRequestNotSent(error)) {
          void queryClient.invalidateQueries({
            queryKey: providersNativeQueryKeys.skillsList(
              targetHostId,
              listParams,
            ),
            exact: true,
          });
        }
        setRemoveError(error.message);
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
    const { name, path, source, removalId } = removeTarget.skill;
    remove.mutate({ name, path, source, removalId });
  };

  return {
    activeDialogTarget: canEdit && client !== null ? removeTarget : null,
    removingPath: remove.isPending ? remove.variables.path : null,
    removeError,
    versionIssue,
    requestRemove: (skill: ProviderSkill, personal: boolean) => {
      const issue = currentVersionIssue();
      if (issue !== null || !hasRemovalId(skill)) {
        setRemoveError(issue ?? SKILL_REMOVE_UNVERIFIED);
        return;
      }
      const list = settledList();
      if (list === null || !list.data?.skills.includes(skill)) {
        setRemoveError(SKILL_REMOVE_FAILED);
        return;
      }
      setRemoveError(null);
      setRemoveTarget({
        skill: { ...skill },
        personal,
        listId: args.listId,
        listVersion: list.dataUpdateCount,
      });
    },
    closeDialog: () => setRemoveTarget(null),
    confirmRemove,
  };
}

function EnvSkillHostCard(props: {
  readonly skill: ListedSkill;
  readonly envEnabled: boolean | null;
  readonly rowKeys: readonly string[];
  readonly isCloudHost: boolean;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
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
  const effectiveEnabled = resolveEffectiveSkillToggle(
    overrideRow,
    props.envEnabled,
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
        <EnvSkillOverrideLine
          skillName={name}
          hostDisplayName={props.hostDisplayName}
          environmentName={props.environmentName}
          enabled={effectiveEnabled}
          environmentEnabled={props.envEnabled ?? true}
          canReset={canEdit ? isCloudHost : false}
          pending={pending}
          onReset={() => props.onReset(overrideRow.revision)}
        />
      ) : null}
    </li>
  );
}

function EnvSkillOverrideLine(props: {
  readonly skillName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly enabled: boolean;
  readonly environmentEnabled: boolean;
  readonly canReset: boolean;
  readonly pending: boolean;
  readonly onReset: () => void;
}): ReactNode {
  const fallback = props.environmentEnabled ? "On" : "Off";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <HostValueSource
        kind="overridden"
        environmentName={props.environmentName}
        className={undefined}
      />
      {props.canReset ? (
        <UseDefaultButton
          hostName={props.hostDisplayName}
          environmentName={props.environmentName}
          settingName={props.skillName}
          current={{ text: props.enabled ? "On" : "Off", mono: false }}
          fallback={{ text: fallback, mono: false }}
          confirmLabel={`Turn ${fallback.toLowerCase()} for ${props.hostDisplayName}`}
          disabled={props.pending}
          onConfirm={props.onReset}
        />
      ) : null}
    </div>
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
            checked={parsed.success ? parsed.data.enabled : false}
            disabled={!canEdit || pending || !isCloudHost || !parsed.success}
            aria-label={`${name} for ${props.providerName} on ${props.hostDisplayName}`}
            onCheckedChange={(checked) => {
              if (parsed.success) props.onToggle(checked, parsed.data);
            }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <HostValueSource
          kind="host-only"
          environmentName=""
          className={undefined}
        />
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

function FolderSkillRemoveAction(props: {
  readonly skill: ProviderSkill;
  readonly versionIssue: string | null;
  readonly pending: boolean;
  readonly onRemove: () => void;
}): ReactNode {
  if (props.versionIssue !== null || !hasRemovalId(props.skill)) {
    return (
      <span className="text-ui-xs text-muted-foreground">
        {props.versionIssue ?? SKILL_REMOVE_UNVERIFIED}
      </span>
    );
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={props.pending}
      aria-label={`Remove ${props.skill.name}`}
      onClick={props.onRemove}
    >
      {props.pending ? <MutedAgentSpinner /> : null}
      Remove
    </Button>
  );
}

function LocalFolderSkillHostCard(props: {
  readonly skill: ProviderSkill;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly isCloudHost: boolean;
  readonly hostRunsEnvironments: boolean | null;
  readonly removeScopes: readonly ProviderNativeScope[];
  readonly removalVersionIssue: string | null;
  readonly removePending: boolean;
  readonly onRequestRemove: (skill: ProviderSkill, isPersonal: boolean) => void;
}): ReactNode {
  const { skill, isCloudHost, providerName } = props;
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
            <HostValueSource
              kind="host-only"
              environmentName=""
              className={undefined}
            />
          ) : null}
          {canRemoveHere ? (
            <FolderSkillRemoveAction
              skill={skill}
              versionIssue={props.removalVersionIssue}
              pending={props.removePending}
              onRemove={() => props.onRequestRemove(skill, personal)}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

interface SkillDraft {
  readonly name: string;
  readonly failure: HostOverrideWriteFailure | null;
}

function HostSkillInlineAddForm(props: {
  readonly addName: string;
  readonly disabled: boolean;
  readonly saving: boolean;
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
        disabled={props.disabled || props.addName.trim().length === 0}
        aria-busy={props.saving}
        onClick={props.onCommit}
      >
        {props.saving ? <MutedAgentSpinner /> : null}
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
  readonly draft: SkillDraft | null;
  readonly pendingPut: HostOverridePut | null;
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

      {props.draft !== null ? (
        <HostSkillInlineAddForm
          addName={props.draft.name}
          disabled={props.locked}
          saving={
            props.pendingPut?.kind === "host_skill" &&
            props.pendingPut.revision === null
          }
          onChange={props.onNameChange}
          onCommit={props.onCommit}
          onCancel={() => {
            props.onCloseDraft();
            queueMicrotask(() => addTriggerRef.current?.focus());
          }}
        />
      ) : null}
      <HostOverrideWriteNotice failure={props.draft?.failure ?? null} />
    </>
  );
}

// A copy that keeps its stored text is delivered from the store even when the
// person's list shows no edited text. Before places were sent a copy applied
// everywhere.
function followsWholeEnvironment(skill: ListedSkill): boolean {
  return (
    !keepsStoredText(skill.mode) &&
    skill.inUse === null &&
    skill.builtIn !== null &&
    skill.builtIn.places.every(
      (place) =>
        place.kind === "environment" || place.kind === "all_environments",
    )
  );
}

function resolveEnvSkillKeys(
  skill: ListedSkill,
  catalog: EnvironmentBuiltInSkillsListResponse | undefined,
) {
  const storeSuffix = `store:${skill.skillId}`;
  const { builtIn, inUse } = skill;
  const name = inUse?.name ?? builtIn?.name ?? skill.skillId;
  if (builtIn === null) {
    return {
      suffix: storeSuffix,
      follows: false,
      rowKeys: [storeSuffix, skill.skillId, name],
    };
  }

  // An app rename leaves the copy under its old name, delivered by store ID.
  // Without a host catalog, keep the offline default for a following copy.
  const builtInId = builtInIdOf(builtIn);
  const follows = followsWholeEnvironment(skill);
  const shipped =
    follows &&
    (catalog?.outcome !== "listed" ||
      catalog.skills.some(
        (app) => app.id === builtInId && app.name === builtIn.name,
      ));
  return {
    suffix: shipped ? `builtin:${builtIn.name}` : storeSuffix,
    follows,
    rowKeys: [
      storeSuffix,
      skill.skillId,
      name,
      `builtin:${builtInId}`,
      builtInId,
    ],
  };
}

interface SkillListWriteGate {
  readonly ready: boolean;
  readonly current: () => boolean;
}

function useSkillListWriteGate(
  environmentId: string | null,
  displayed: SkillListAnswer | undefined,
): SkillListWriteGate {
  const { userId } = useSkillStoreViewer();
  const client = useQueryClient();
  const key = skillStoreQueryKeys.list(userId, environmentId);
  const subscribe = useQueryEntrySubscribe(key);
  // The list goes stale immediately. A write needs a settled read, including
  // at the press before a changed identity has reached the rendered switch.
  const current = (): boolean => {
    const state = client.getQueryState<SkillListAnswer>(key);
    return (
      state?.status === "success" &&
      state.fetchStatus === "idle" &&
      !state.isInvalidated &&
      state.data === displayed
    );
  };
  const ready = useSyncExternalStore(subscribe, current);
  return { ready, current };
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
  readonly envGate: SkillListWriteGate;
  readonly readiness: HostLiveReadiness;
  readonly addedSkills: readonly HostOverrideRow[];
  readonly localFolderSkills: readonly ProviderSkill[];
  readonly toggleOverrideBySuffix: ReadonlyMap<string, HostOverrideRow>;
  readonly hostRunsEnvironments: boolean | null;
  readonly removeScopes: readonly ProviderNativeScope[];
  readonly removalVersionIssue: string | null;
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
  const client = useQueryClient();
  const live =
    environmentId !== null &&
    props.readiness.liveReadable &&
    props.envSkills.some(followsWholeEnvironment)
      ? props.readiness.client
      : null;
  const { userId } = useSkillStoreViewer();
  const method = "environment.builtInSkills.list";
  const params = { environmentId: environmentId ?? "" };
  // The host ships one catalog across provider accounts. Going offline
  // clears the selected account while the same viewer still needs its names.
  const cacheKeyIdentity = [userId];
  // A null requester has no host in its key. Observe the original host's
  // entry across offline remounts without providing any way to dial it.
  const catalogKey = [
    ...hostQueryKeys.method<HostRpcRegistry, typeof method>(
      hostId,
      method,
      params,
    ),
    ...cacheKeyIdentity,
  ];
  const cached = useQuery(
    queryOptions<EnvironmentBuiltInSkillsListResponse>({
      queryKey: catalogKey,
      queryFn: skipToken,
      subscribed: !props.readiness.liveReadable && environmentId !== null,
    }),
  );
  const shipped = useHostQuery<HostRpcRegistry, typeof method>({
    client: live,
    method,
    params,
    cacheKeyIdentity,
    options: { enabled: live !== null },
  });
  const catalog = live === null ? cached.data : shipped.data;
  const subscribe = useQueryEntrySubscribe(catalogKey);
  const catalogCurrent = (): boolean => {
    const state =
      client.getQueryState<EnvironmentBuiltInSkillsListResponse>(catalogKey);
    if (live === null) return state?.data === catalog;
    return (
      state?.status === "success" &&
      state.fetchStatus === "idle" &&
      !state.isInvalidated &&
      catalog?.outcome === "listed" &&
      state.data === catalog
    );
  };
  const catalogReady = useSyncExternalStore(subscribe, catalogCurrent);
  const catalogFailed =
    live !== null &&
    (shipped.isError ||
      (shipped.isSuccess && shipped.data.outcome === "not_served"));
  return (
    <ul className="flex w-full flex-col gap-2">
      {catalogFailed ? (
        <li>
          <TeamReadFailed
            message="Couldn't read this host's built-in skills."
            onRetry={() => void shipped.refetch()}
          />
        </li>
      ) : null}
      {props.envSkills.map((skill) => {
        const { suffix, rowKeys, follows } = resolveEnvSkillKeys(
          skill,
          catalog,
        );
        const canWrite = (): boolean =>
          props.envGate.current() && (!follows || catalogCurrent());
        const envToggle = readSkillProviderToggle(
          props.envItems,
          props.providerId,
          suffix,
        );
        const overrideRow = props.toggleOverrideBySuffix.get(suffix) ?? null;
        return (
          <EnvSkillHostCard
            key={skill.skillId}
            skill={skill}
            envEnabled={envToggle.enabled}
            rowKeys={rowKeys}
            isCloudHost={props.isCloudHost}
            providerName={props.providerName}
            hostDisplayName={props.hostDisplayName}
            environmentName={props.environmentName}
            overrideRow={overrideRow}
            canEdit={props.canEdit}
            pending={
              props.pending ||
              !props.envGate.ready ||
              (follows && !catalogReady)
            }
            onRegisterRow={props.onRegisterRow}
            onToggle={(checked) => {
              if (environmentId === null || !canWrite()) return;
              // Back at the environment's value, the host follows it again.
              if (
                overrideRow !== null &&
                checked === (envToggle.enabled ?? true)
              ) {
                props.onDeleteOverride({
                  environmentId,
                  hostId,
                  kind: "skill_provider_toggle",
                  key: `${prefix}${suffix}`,
                  revision: overrideRow.revision,
                });
                return;
              }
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
              if (environmentId === null || !canWrite()) return;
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
          isCloudHost={props.isCloudHost}
          hostRunsEnvironments={props.hostRunsEnvironments}
          removeScopes={props.removeScopes}
          removalVersionIssue={props.removalVersionIssue}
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
  const envGate = useSkillListWriteGate(environmentId, envSkillsQuery.data);
  const environmentReadFailed =
    isCloudHost && (envSkillsQuery.isError || envSkillsQuery.data === null);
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

  const [rowFailure, setRowFailure] = useState<HostOverrideWriteFailure | null>(
    null,
  );
  const rowFeedback = () => {
    setRowFailure(null);
    return {
      onSettled: (
        answer: HostOverrideWriteAnswer | undefined,
        error: unknown,
      ) => {
        if (answer?.outcome === "saved") return;
        setRowFailure(
          answer === undefined
            ? { kind: "error", error }
            : { kind: "answer", answer },
        );
      },
    };
  };
  const [draft, setDraft] = useState<SkillDraft | null>(null);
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
    setRowFailure(null);
    putOverride.mutate(
      {
        environmentId,
        hostId,
        kind: "host_skill",
        key: `${prefix}${trimmed}`,
        value: { enabled: true, origin: "added" },
        revision: null,
      },
      {
        onSettled: (answer, error) => {
          setDraft((current) => {
            if (current !== draft) return current;
            if (answer?.outcome === "saved") return null;
            const failure: HostOverrideWriteFailure =
              answer === undefined
                ? { kind: "error", error }
                : { kind: "answer", answer };
            return { ...draft, failure };
          });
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
        draft={draft}
        pendingPut={putOverride.isPending ? putOverride.variables : null}
        offlineNote={!readiness.liveReadable ? readiness.offlineNote : null}
        onStartAdd={() =>
          setDraft((current) => current ?? { name: "", failure: null })
        }
        onNameChange={(name) => setDraft({ name, failure: null })}
        onCommit={commitAdd}
        onCloseDraft={() => setDraft(null)}
      />

      {environmentReadFailed ? (
        <TeamReadFailed
          message={skillsReadFailed(environmentName)}
          onRetry={() => void envSkillsQuery.refetch()}
        />
      ) : null}
      <FolderSkillsReadStatus query={query} />

      {folderRemove.removeError !== null ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive"
        >
          {folderRemove.removeError}
        </div>
      ) : null}

      <HostOverrideWriteNotice failure={rowFailure} />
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
        envGate={envGate}
        readiness={readiness}
        addedSkills={addedSkills}
        localFolderSkills={skills}
        toggleOverrideBySuffix={toggleOverrideBySuffix}
        hostRunsEnvironments={hostRunsEnvironments}
        removeScopes={removeScopes}
        removalVersionIssue={folderRemove.versionIssue}
        removingPath={folderRemove.removingPath}
        onRegisterRow={registerRow}
        onPutOverride={(write) => putOverride.mutate(write, rowFeedback())}
        onDeleteOverride={(write) =>
          deleteOverride.mutate(write, rowFeedback())
        }
        onRequestRemoveFolderSkill={folderRemove.requestRemove}
      />

      <ConfirmDestructiveDialog
        blockedReason={null}
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) folderRemove.closeDialog();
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
