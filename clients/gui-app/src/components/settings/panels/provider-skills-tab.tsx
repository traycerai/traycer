import {
  HostMethodVersionUnsatisfiedError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AddToPersonalButton,
  PersonalEntryMark,
  type PersonalMarkTarget,
} from "@/components/settings/personal/personal-entry-mark";
import {
  PERSONAL_ENTRY_LOCKED_TEXT,
  SKILL_EDIT_REVOKED_TEXT,
  personalRemoveText,
  usePersonalEntryApplied,
} from "@/components/settings/personal/personal-page-context";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type {
  ProviderNativeScope,
  ProviderSkill,
  ProviderSkillsCapabilities,
  ProviderSkillSourceBadge,
  ProvidersSkillsMutateAction,
} from "@traycer/protocol/host/provider-native-schemas";
import { ChevronRight, ListFilter, Plus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { SkillsMutateData } from "@/hooks/providers/native-response-map";
import { useProvidersSkillsList } from "@/hooks/providers/use-providers-skills-list-query";
import { useProvidersSkillsMutate } from "@/hooks/providers/use-providers-skills-mutate-mutation";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { SETTINGS_ROW_STACK } from "@/components/settings/settings-row-layout";
import { cn } from "@/lib/utils";
import { fileContentRevision } from "@/lib/workspace/file-content-revision";
import { ProviderSkillComposerDialog } from "./provider-skill-composer-dialog";
import {
  isExternalDriftError,
  isSharedFolderSkill,
  isSkillUpdateNoOp,
  providerRootFromSkills,
  HOST_NOT_KNOWN_REASON,
  sharedFolderReadOnlyReason,
  skillActionAdvertised,
  skillAudiences,
  skillAuthoring,
  skillIsEditable,
  skillOriginDisplay,
  skillProviderScopeVisible,
  type SkillEditTarget,
} from "./provider-skill-composer-model";
import { ProviderSkillDetailDialog } from "./provider-skill-detail-dialog";
import { skillRemovability } from "./provider-skill-removable";
import {
  SKILL_CONFLICT_LABEL,
  SKILL_CONFLICT_TONE,
  SKILL_CONFLICT_TOOLTIP,
  skillSourceLabel,
  SKILL_SOURCE_ORDER,
  SKILL_SOURCE_TONE,
} from "./provider-skill-source-badge";
import {
  filterProviderSkills,
  isProviderListSearchActive,
} from "./provider-list-search-filter";
import {
  ProviderListSearch,
  ProviderListSearchEmptyState,
} from "./provider-list-search";
import { McpScopePicker } from "./provider-mcp-scope-picker";
import { useProviderNativeScope } from "./use-provider-native-scope";
import { useSkillEnvironmentRoute } from "./use-skill-environment-route";

import {
  useConfigurationSource,
  useCanEditConfiguration,
} from "@/components/settings/environment/configuration-source";
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { EnvironmentSkillImportDialog } from "@/components/settings/environment/environment-skill-import-dialog";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { HostReadFailure } from "@/components/settings/host-scope/host-scope-gate";
import { AntigravityAccountScopeBar } from "./antigravity-account-scope-bar";
import {
  antigravityAccountKey,
  antigravityAccountSelectionFor,
  type AntigravityAccountTabContext,
} from "./antigravity-account-selection";

const EMPTY_SKILLS: readonly ProviderSkill[] = [];
const ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE =
  "This account uses the legacy Antigravity server runtime, so its skills are read-only here. Re-authenticate this account on the CLI runtime in Profiles to add or edit skills.";

export function ProviderSkillsTab({
  state,
  accountContext = null,
}: {
  readonly state: ProviderCliState;
  readonly accountContext?: AntigravityAccountTabContext | null;
}): ReactNode {
  const caps = state.nativeCapabilities.skills;
  if (caps === null) {
    return (
      <div className="flex flex-col gap-1 rounded-lg border border-border/60 p-4">
        <div className="text-ui-sm font-medium text-foreground">Skills</div>
        <p className="text-ui-xs text-muted-foreground">
          This provider does not support skills.
        </p>
      </div>
    );
  }
  return (
    <ProviderSkillsTabBody
      key={antigravityAccountKey(accountContext)}
      providerId={state.providerId}
      providerLabel={PROVIDER_DISPLAY_NAMES[state.providerId]}
      caps={caps}
      accountContext={accountContext}
    />
  );
}

// eslint-disable-next-line complexity
function ProviderSkillsTabBody({
  providerId,
  providerLabel,
  caps,
  accountContext,
}: {
  readonly providerId: ProviderId;
  readonly providerLabel: string;
  readonly caps: ProviderSkillsCapabilities;
  readonly accountContext: AntigravityAccountTabContext | null;
}): ReactNode {
  const accountSelection = antigravityAccountSelectionFor(accountContext);
  const requiresAccount = providerId === "antigravity";
  const activeAccount = accountSelection?.account ?? null;
  const accountReady = !requiresAccount || activeAccount !== null;
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const team = source.kind === "pool";
  const scopeState = useProviderNativeScope(
    team ? ["global"] : caps.actionScopes.list,
  );
  const {
    targets,
    workspaceRoot,
    setWorkspaceRoot,
    browseForWorkspace,
    browsePending,
    multiScope,
    effectiveScope,
    setScope,
    projectNeedsWorkspace,
    listWorkspaceRoot,
    listEnabled,
    workspacesLoading,
  } = scopeState;
  const canList =
    caps.actionScopes.list.includes(effectiveScope) &&
    listEnabled &&
    accountReady;
  // Authoring gates use the selected scope so a project-only create verb does
  // not appear while viewing Global (and vice versa). The composer still
  // sends the same scopeTuple as the list — destination copy for project
  // writes is imperfect when the list is empty (providerRoot unknown); full
  // project-path preview remains a follow-up.
  const authoring = skillAuthoring(caps, effectiveScope);

  const listQuery = useProvidersSkillsList({
    providerId,
    scope: effectiveScope,
    workspaceRoot: listWorkspaceRoot,
    account: activeAccount,
    enabled: canList,
  });
  const mutate = useProvidersSkillsMutate();

  // Conditional mount: false unmounts the composer and discards the draft.
  const [composerOpen, setComposerOpen] = useState(false);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  // Holds the whole skill, not an id: `ProviderSkill` has no stable key of its
  // own (the list is keyed by `source:path`), and the dialog wants the same
  // frontmatter the row already has rather than re-deriving it.
  const [openSkill, setOpenSkill] = useState<ProviderSkill | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ProviderSkill | null>(null);
  const removeTargetPersonal = usePersonalEntryApplied(
    "skills",
    providerId === "antigravity" ? null : (removeTarget?.name ?? null),
    effectiveScope,
  );
  const [updateConfirm, setUpdateConfirm] = useState<ProviderSkill | null>(
    null,
  );
  // Bumped after a successful update so the open detail's file query
  // refetches in place. The list row snapshot is replaced separately.
  const [detailFileEpoch, setDetailFileEpoch] = useState(0);
  // Skill mutation errors render inside the open detail dialog.
  const [detailError, setDetailError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  // Which source badges are filtered OUT. Empty = everything shown, which is
  // the default and the state the trigger's "active" dot keys off.
  const [hiddenSources, setHiddenSources] = useState<
    ReadonlySet<ProviderSkillSourceBadge>
  >(() => new Set());

  const skills = listQuery.data?.skills ?? EMPTY_SKILLS;
  const sourceFilterActive = hiddenSources.size > 0;
  const filteredSkills = useMemo(
    () =>
      filterProviderSkills(
        sourceFilterActive
          ? skills.filter((skill) => !hiddenSources.has(skill.source))
          : skills,
        searchQuery,
      ),
    [skills, hiddenSources, sourceFilterActive, searchQuery],
  );
  const skillSearchActive = isProviderListSearchActive(searchQuery);
  const isMutating = mutate.isPending;
  // `canList &&` is load-bearing: a disabled TanStack query stays `isPending`
  // forever (pending status, idle fetchStatus), so without it a contract whose
  // skills surface cannot list would sit on the spinner instead of falling
  // through to the empty state. Hoisted out of JSX because `eslint --fix`
  // (react/jsx-no-leaked-render) rewrites a logical `&&` inside a JSX attribute
  // into `cond ? value : null`, which would make this `boolean | null` and fail
  // `SkillsListBody`'s `listLoading: boolean` prop — same reason
  // `deleteDialogPending` is hoisted in provider-mcp-tab.tsx.
  const listLoading = canList && (listQuery.isLoading || listQuery.isPending);
  const removePending = isRemovePending(isMutating, pendingKey);
  const composerPending = isComposerPending(isMutating, pendingKey);
  const updatePending = isUpdatePending(isMutating, pendingKey);
  const editPending = isEditPending(isMutating, pendingKey);
  const accountReadOnly = listQuery.data?.readOnly === true;
  // An account's list is what says whether it can be written, so its writes
  // wait for that answer: while the list is pending, a read-only account
  // would otherwise offer Add skill.
  const accountWritable = requiresAccount
    ? listQuery.data !== undefined && !accountReadOnly
    : !accountReadOnly;
  const allowed = skillWrites({
    caps,
    scope: effectiveScope,
    canEdit: canEdit && accountReady && accountWritable,
    team,
    needsWorkspace: projectNeedsWorkspace,
  });
  const canEditHere = allowed.edit;
  const canUpdateHere = allowed.update;
  // Hoisted: eslint rewrites `a && b` in JSX attrs to `a ? b : null`.
  const globalOnly = !multiScope && effectiveScope === "global";
  // Hoisted: eslint rewrites `a && b` in JSX attrs to `a ? b : null`, widening
  // boolean props to `boolean | null`.
  const canAuthorHere = allowed.author;

  // Read off the listing rather than mirrored from host code, so the composer
  // can name the provider's own skills folder without a second copy of that
  // table drifting here. Not memoized: `skills` is a fresh array on every
  // render (`?? []` on an optional query result), so a `useMemo` keyed on it
  // would recompute every time anyway while implying it does not.
  const providerRoot = providerRootFromSkills(skills);
  const environment = useSkillEnvironmentRoute();
  const audiences = skillAudiences({
    hostRunsEnvironments: environment.hostRunsEnvironments,
    environmentAvailable: environment.served !== null,
    canProviderScope: skillProviderScopeVisible({
      effectiveScope,
      createScopes: caps.actionScopes.create,
      importScopes: caps.actionScopes.import,
    }),
    effectiveScope,
  });
  const {
    personal: openSkillPersonal,
    editable: openSkillEditable,
    updatable: openSkillUpdatable,
    readOnly: openSkillReadOnly,
  } = useOpenSkillActions({
    providerId,
    openSkill,
    canEditHere,
    canUpdateHere,
    scope: effectiveScope,
    hostRunsEnvironments: environment.hostRunsEnvironments,
  });
  // The source a composer handed to the environment's import.
  const [environmentImport, setEnvironmentImport] = useState<string | null>(
    null,
  );

  const handleBrowse = useCallback(() => {
    void browseForWorkspace()
      .then((path) => {
        if (path === null) return;
        setWorkspaceRoot(path);
        setScope("project");
      })
      .catch(() => {
        reportableErrorToast("Couldn't open the folder picker.", undefined, {
          title: "Could not add folders",
          message: "The folder picker failed to open.",
          code: null,
          source: "Folders",
        });
      });
  }, [browseForWorkspace, setScope, setWorkspaceRoot]);

  function openComposer(): void {
    setComposerOpen(true);
  }

  // Kept in a layout effect, so it is committed before any later event or
  // continuation reads it.
  const liveWrites = useRef({
    canAuthor: canAuthorHere,
    accountWritable,
    accountReadOnly,
  });
  useLayoutEffect(() => {
    liveWrites.current = {
      canAuthor: canAuthorHere,
      accountWritable,
      accountReadOnly,
    };
    // The body is keyed by account, so once it is gone its account is no
    // longer the selected one: a write still waiting on its inspect or hash
    // must not reach it.
    return () => {
      liveWrites.current = {
        canAuthor: false,
        accountWritable: false,
        accountReadOnly: false,
      };
    };
  });

  /**
   * The refusal a write meets now, read from the latest committed render. An
   * open dialog outlives the gate that opened it, and a composer import
   * waiting on its inspect or an edit waiting on its hash continues in a
   * closure from the render that started it: the account can turn read-only
   * in between, and then the send is refused here, with the reason, rather
   * than by the host.
   */
  function accountWriteRefusal(fallback: string): string | null {
    const live = liveWrites.current;
    if (live.accountWritable) return null;
    return live.accountReadOnly
      ? ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE
      : fallback;
  }

  function onEdit(
    skill: ProviderSkill,
    target: SkillEditTarget,
  ): Promise<boolean> {
    const refusal = accountWriteRefusal("Couldn't edit this skill.");
    setDetailError(refusal);
    if (refusal !== null) return Promise.resolve(false);
    setPendingKey(`edit:${skill.path}`);
    return fileContentRevision(target.baseline)
      .then((expectedHash) => {
        const late = accountWriteRefusal("Couldn't edit this skill.");
        if (late !== null) throw new Error(late);
        return mutate.mutateAsync({
          providerId,
          environmentId: source.kind === "pool" ? source.environmentId : null,
          scope: effectiveScope,
          workspaceRoot: listWorkspaceRoot,
          account: activeAccount,
          mutation: {
            action: "edit",
            path: target.path,
            expectedHash,
            name: target.name,
            description: target.description,
            body: target.body,
          },
          suppressToast: true,
        });
      })
      .then((data) => {
        const next = skillAfterEdit(data, skill, target.name);
        if (next !== null) setOpenSkill(next);
        return true;
      })
      .catch((err: unknown) => {
        setDetailError(skillMutationMessage(err, "Couldn't edit this skill."));
        return false;
      })
      .finally(() => {
        setPendingKey(null);
      });
  }

  async function onComposerMutate(
    mutation: ProvidersSkillsMutateAction,
  ): Promise<SkillsMutateData> {
    // Asked on every send, an import's automatic follow-up included.
    const live = liveWrites.current;
    if (!live.canAuthor) {
      throw new Error(
        live.accountReadOnly
          ? ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE
          : "Couldn't add this skill.",
      );
    }
    setPendingKey(`composer:${mutation.action}`);
    try {
      return await mutate.mutateAsync({
        providerId,
        environmentId: source.kind === "pool" ? source.environmentId : null,
        scope: effectiveScope,
        workspaceRoot: listWorkspaceRoot,
        account: activeAccount,
        mutation,
        // The composer renders failures inline, so the hook's global toast
        // would double-report the same error.
        suppressToast: true,
      });
    } finally {
      setPendingKey(null);
    }
  }

  /**
   * Removal gets its own path rather than reusing `onComposerMutate`: its
   * success and failure land in different places. Success must close BOTH
   * dialogs (the open skill no longer exists); failure has to surface inside
   * the skill dialog, not in a composer that is not even mounted.
   */
  async function onUpdate(
    skill: ProviderSkill,
    confirm: boolean,
  ): Promise<void> {
    const refusal = accountWriteRefusal("Couldn't update this skill.");
    setDetailError(refusal);
    if (refusal !== null) {
      setUpdateConfirm(null);
      return;
    }
    setPendingKey(`update:${skill.path}`);
    try {
      const data = await mutate.mutateAsync({
        providerId,
        environmentId: source.kind === "pool" ? source.environmentId : null,
        scope: effectiveScope,
        workspaceRoot: listWorkspaceRoot,
        account: activeAccount,
        mutation: confirm
          ? {
              action: "update",
              name: skill.name,
              path: skill.path,
              confirm: true,
            }
          : { action: "update", name: skill.name, path: skill.path },
        suppressToast: true,
      });
      setUpdateConfirm(null);
      toast.success("Updated from source");
      const next = skillAfterUpdate(data, skill);
      if (next === null) {
        setOpenSkill(null);
      } else {
        setOpenSkill(next);
        setDetailFileEpoch((epoch) => epoch + 1);
      }
    } catch (err) {
      if (!confirm && isExternalDriftError(err)) {
        setUpdateConfirm(skill);
        return;
      }
      if (isSkillUpdateNoOp(err)) {
        setUpdateConfirm(null);
        toast.success("Already up to date");
        return;
      }
      setUpdateConfirm(null);
      setDetailError(skillMutationMessage(err, "Couldn't update this skill."));
    } finally {
      setPendingKey(null);
    }
  }

  function onRemove(skill: ProviderSkill): void {
    const refusal = accountWriteRefusal("Couldn't remove this skill.");
    setDetailError(refusal);
    if (refusal !== null) {
      setRemoveTarget(null);
      return;
    }
    setPendingKey(`remove:${skill.path}`);
    mutate.mutate(
      {
        providerId,
        environmentId: source.kind === "pool" ? source.environmentId : null,
        scope: effectiveScope,
        workspaceRoot: listWorkspaceRoot,
        account: activeAccount,
        // `name` AND `path`: the host re-lists and matches on both (plus a
        // realpath containment check) before deleting anything, so sending the
        // pair the row was rendered from is what lets it refuse a stale one.
        mutation: { action: "remove", name: skill.name, path: skill.path },
        suppressToast: true,
      },
      {
        onSuccess: () => {
          setPendingKey(null);
          setRemoveTarget(null);
          setOpenSkill(null);
        },
        onError: (err) => {
          setPendingKey(null);
          // Close the confirmation but keep the skill dialog open: that is
          // where the error renders, and re-confirming an operation that just
          // failed is not the next step.
          setRemoveTarget(null);
          setDetailError(
            skillMutationMessage(err, "Couldn't remove this skill."),
          );
        },
      },
    );
  }

  function renderDialogs(): ReactNode {
    return (
      <>
        {composerOpen ? (
          <ProviderSkillComposerDialog
            providerLabel={providerLabel}
            authoring={authoring}
            listScope={effectiveScope}
            providerRoot={providerRoot}
            audiences={audiences}
            environment={environment.served}
            pending={composerPending || environment.writing}
            onMutate={onComposerMutate}
            onEnvironmentWrite={environment.write}
            onEnvironmentImport={(from) => {
              setComposerOpen(false);
              setEnvironmentImport(from);
            }}
            onClose={() => {
              setComposerOpen(false);
            }}
          />
        ) : null}

        {environmentImport === null || environment.served === null ? null : (
          <ConfigurationSourceBoundary
            target={
              environment.served.team
                ? {
                    kind: "team",
                    environmentId: environment.served.environmentId,
                  }
                : { kind: "personal" }
            }
            section={null}
          >
            <EnvironmentSkillImportDialog
              hostClient={environment.hostClient}
              searchable={false}
              initialSource={environmentImport}
              onClose={() => {
                setEnvironmentImport(null);
              }}
            />
          </ConfigurationSourceBoundary>
        )}

        {openSkill === null ? null : (
          <ProviderSkillDetailDialog
            policyControl={null}
            policyFeedback={null}
            skill={openSkill}
            sourceLabel={skillSourceLabel(openSkill.source, providerLabel)}
            removal={
              openSkillReadOnly
                ? {
                    kind: "blocked",
                    reason:
                      environment.hostRunsEnvironments === null
                        ? HOST_NOT_KNOWN_REASON
                        : sharedFolderReadOnlyReason(
                            effectiveScope === "global"
                              ? (environment.served?.name ?? null)
                              : null,
                          ),
                  }
                : skillRemovability({
                    removeScopes: allowed.removeScopes,
                    source: openSkill.source,
                    effectiveScope,
                    conflict: openSkill.conflict === true,
                  })
            }
            removePending={removePending}
            removeDisabled={isMutating}
            actionError={detailError}
            lockedNote={openSkillPersonal ? PERSONAL_ENTRY_LOCKED_TEXT : null}
            canEdit={openSkillEditable}
            // A draft held while editing was taken away says why Save is
            // off: the dashboard owns a Personal entry, and a role or scope
            // change takes the rest. Shown only while the editor is locked.
            editRevokedNote={
              openSkillPersonal
                ? PERSONAL_ENTRY_LOCKED_TEXT
                : SKILL_EDIT_REVOKED_TEXT
            }
            onDraftHeldChange={null}
            canUpdate={openSkillUpdatable}
            origin={skillOriginDisplay(openSkill)}
            updatePending={updatePending}
            editPending={editPending}
            onStartEdit={() => {
              setDetailError(null);
            }}
            onSave={(target) => onEdit(openSkill, target)}
            onRequestUpdate={() => {
              void onUpdate(openSkill, false);
            }}
            onRequestRemove={() => {
              setRemoveTarget(openSkill);
            }}
            onClose={() => {
              setOpenSkill(null);
              setDetailError(null);
            }}
            fileEpoch={detailFileEpoch}
            // A provider's own list carries no content key to follow.
            contentKey={null}
          />
        )}

        <SkillRemoveConfirm
          target={removeTarget}
          personal={removeTargetPersonal}
          pending={removePending}
          onCancel={() => {
            setRemoveTarget(null);
          }}
          onConfirm={onRemove}
        />

        <SkillUpdateConfirm
          target={updateConfirm}
          pending={updatePending}
          onCancel={() => {
            setUpdateConfirm(null);
          }}
          onConfirm={(skill) => {
            void onUpdate(skill, true);
          }}
        />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {accountContext !== null && accountSelection !== null ? (
        <AntigravityAccountScopeBar
          context={accountContext}
          selection={accountSelection}
          surfaceLabel="skills"
        />
      ) : null}
      {accountReadOnly ? (
        <div
          role="note"
          data-testid="antigravity-server-skills-read-only-notice"
          className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-ui-xs text-muted-foreground"
        >
          {ANTIGRAVITY_SERVER_SKILLS_READ_ONLY_NOTICE}
        </div>
      ) : null}
      {/*
        Global/project is WHERE the skill files live (host vs workspace). The
        composer's "Available to" control is a different axis — this provider's
        own folder vs the environment — and must not look like a second scope
        picker.
      */}
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2",
          SETTINGS_ROW_STACK.container,
        )}
      >
        {globalOnly ? (
          <p className="text-ui-xs text-muted-foreground">
            {source.kind === "pool" ? (
              <CloudSkillsScopeCaption
                configuration={source.configuration}
                providerLabel={providerLabel}
              />
            ) : (
              "Applies to every folder on this host."
            )}
          </p>
        ) : (
          <McpScopePicker
            multiScope={multiScope}
            effectiveScope={effectiveScope}
            targets={targets}
            workspaceRoot={workspaceRoot}
            loading={workspacesLoading}
            browsePending={browsePending}
            locationLabel="Skills location"
            onBrowse={handleBrowse}
            onSelectGlobal={() => {
              setScope("global");
            }}
            onSelectProject={(path) => {
              setWorkspaceRoot(path);
              setScope("project");
            }}
          />
        )}
        <SkillEntryButton
          canAuthor={canAuthorHere}
          disabled={isMutating}
          onOpen={openComposer}
        />
      </div>

      {!projectNeedsWorkspace ? (
        <div className="flex items-center gap-2">
          <ProviderListSearch
            query={searchQuery}
            onQueryChange={setSearchQuery}
            resultCount={filteredSkills.length}
            resourceLabel="skills"
          />
          <SkillSourceFilterMenu
            skills={skills}
            providerLabel={providerLabel}
            hiddenSources={hiddenSources}
            onHiddenSourcesChange={setHiddenSources}
          />
        </div>
      ) : null}

      <SkillsListBody
        markTarget={{ entryKind: "skills", providerId, scope: effectiveScope }}
        hostRunsEnvironments={environment.hostRunsEnvironments}
        environmentName={environment.served?.name ?? null}
        providerLabel={providerLabel}
        projectNeedsWorkspace={projectNeedsWorkspace}
        workspacesLoading={workspacesLoading}
        listLoading={listLoading}
        listError={listQuery.isError}
        listFailure={listQuery.error}
        errorMessage={listQuery.isError ? listQuery.error.message : null}
        skills={filteredSkills}
        unfilteredSkillCount={skills.length}
        searchQuery={searchQuery}
        searchActive={skillSearchActive}
        sourceFilterActive={sourceFilterActive}
        canAuthor={canAuthorHere}
        disabled={isMutating}
        onOpenComposer={openComposer}
        onOpenSkill={setOpenSkill}
      />

      {renderDialogs()}
    </div>
  );
}

/** Where a cloud configuration's global skill applies. */
function CloudSkillsScopeCaption(props: {
  readonly configuration: "personal" | "team";
  readonly providerLabel: string;
}): ReactNode {
  const name = useConfigurationName();
  return props.configuration === "personal"
    ? `Which of Personal's skills ${props.providerLabel} uses, on every computer and sandbox running Personal.`
    : `Which of ${name}'s skills ${props.providerLabel} uses, on every host running ${name}.`;
}

function skillAfterUpdate(
  data: SkillsMutateData,
  previous: ProviderSkill,
): ProviderSkill | null {
  if (data.kind !== "skills") return null;
  for (const row of data.skills) {
    if (row.path === previous.path) return row;
  }
  return null;
}

function skillAfterEdit(
  data: SkillsMutateData,
  previous: ProviderSkill,
  name: string,
): ProviderSkill | null {
  if (data.kind !== "skills") return null;
  for (const row of data.skills) {
    if (row.source === previous.source && row.name === name) return row;
  }
  return null;
}

/**
 * Scoped to the remove key so a concurrent create/import spinner never locks
 * the Remove button, and vice versa. A plain function rather than an inline
 * `&&` chain because `eslint --fix` (react/jsx-no-leaked-render) rewrites a
 * logical `&&` inside a JSX attribute into `cond ? value : null`, widening a
 * boolean prop to `boolean | null`.
 */
function isRemovePending(isMutating: boolean, pendingKey: string | null) {
  return isMutating && pendingKey !== null && pendingKey.startsWith("remove:");
}

function isComposerPending(isMutating: boolean, pendingKey: string | null) {
  return (
    isMutating && pendingKey !== null && pendingKey.startsWith("composer:")
  );
}

function isUpdatePending(isMutating: boolean, pendingKey: string | null) {
  return isMutating && pendingKey !== null && pendingKey.startsWith("update:");
}

function isEditPending(isMutating: boolean, pendingKey: string | null) {
  return isMutating && pendingKey !== null && pendingKey.startsWith("edit:");
}

/**
 * One Add skill button opens the composer import-first
 * (or write-only when import is not advertised). No menu, no Import/New pair.
 */
function SkillEntryButton({
  canAuthor,
  disabled,
  onOpen,
}: {
  readonly canAuthor: boolean;
  readonly disabled: boolean;
  readonly onOpen: () => void;
}): ReactNode {
  if (!canAuthor) return null;
  return (
    <Button
      type="button"
      size="xs"
      className="h-7"
      disabled={disabled}
      onClick={onOpen}
    >
      <Plus className="size-3.5" />
      Add skill
    </Button>
  );
}

/**
 * Multi-select filter over the source badges, sitting beside search. Options
 * are the source types actually present in the list (a provider with no plugin
 * skills gets no dead "Plugin" row); everything starts selected, and
 * deselecting a type hides its rows.
 */
function SkillSourceFilterMenu({
  skills,
  providerLabel,
  hiddenSources,
  onHiddenSourcesChange,
}: {
  readonly skills: readonly ProviderSkill[];
  readonly providerLabel: string;
  readonly hiddenSources: ReadonlySet<ProviderSkillSourceBadge>;
  readonly onHiddenSourcesChange: (
    next: ReadonlySet<ProviderSkillSourceBadge>,
  ) => void;
}): ReactNode {
  const present = SKILL_SOURCE_ORDER.filter((source) =>
    skills.some((skill) => skill.source === source),
  );
  if (present.length === 0) return null;
  const active = hiddenSources.size > 0;
  const label = active
    ? "Filter skills by type, some types hidden"
    : "Filter skills by type";
  return (
    <DropdownMenu>
      <TooltipWrapper label={label} side="top" sideOffset={4} align="center">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={label}
            className="relative shrink-0"
          >
            <ListFilter className="size-3.5" aria-hidden />
            {/* A dot, not a count: it only has to say "the list is narrowed". */}
            {active ? (
              <span
                aria-hidden
                className="pointer-events-none absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-background"
              />
            ) : null}
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        align="end"
        className="w-[min(10rem,calc(100vw-2rem))]"
      >
        <DropdownMenuLabel>Show</DropdownMenuLabel>
        {present.map((source) => (
          <DropdownMenuCheckboxItem
            key={source}
            checked={!hiddenSources.has(source)}
            // Keep the menu open across toggles - narrowing to one type means
            // unchecking two, and a menu that closes per click makes that three
            // openings.
            onSelect={(event) => {
              event.preventDefault();
            }}
            onCheckedChange={(checked) => {
              const next = new Set(hiddenSources);
              if (checked) next.delete(source);
              else next.add(source);
              onHiddenSourcesChange(next);
            }}
          >
            {skillSourceLabel(source, providerLabel)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SkillRemoveConfirm({
  target,
  personal,
  pending,
  onCancel,
  onConfirm,
}: {
  readonly target: ProviderSkill | null;
  /** One of the person's settings: Remove is forwarded as the item's delete. */
  readonly personal: boolean;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (skill: ProviderSkill) => void;
}): ReactNode {
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title="Remove skill"
      // Names the PATH, not just the skill: removal deletes a directory, and
      // which of the four skill roots it sits in is the part the name alone
      // cannot tell you. A Personal skill leaves every host instead.
      description={
        target !== null && personal
          ? personalRemoveText(target.name)
          : removeDescription(target)
      }
      cascadeSummary={null}
      actionLabel="Remove"
      isPending={pending}
      onConfirm={() => {
        if (target === null) return;
        onConfirm(target);
      }}
    />
  );
}

function removeDescription(target: ProviderSkill | null): string {
  if (target === null) return "";
  if (target.source === "shared") {
    return `Delete “${target.name}” from disk? Removing a shared skill removes it for every provider. Its folder and SKILL.md are removed from ${target.path}.`;
  }
  return `Delete “${target.name}” from disk? Its folder and SKILL.md are removed from ${target.path}.`;
}

function SkillUpdateConfirm({
  target,
  pending,
  onCancel,
  onConfirm,
}: {
  readonly target: ProviderSkill | null;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (skill: ProviderSkill) => void;
}): ReactNode {
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title="Overwrite local edits?"
      description={
        target === null
          ? ""
          : `“${target.name}” has local edits that will be overwritten by the source.`
      }
      cascadeSummary={null}
      actionLabel="Update"
      isPending={pending}
      onConfirm={() => {
        if (target === null) return;
        onConfirm(target);
      }}
    />
  );
}

function SkillsListBody({
  markTarget,
  hostRunsEnvironments,
  environmentName,
  providerLabel,
  projectNeedsWorkspace,
  workspacesLoading,
  listLoading,
  listError,
  listFailure,
  errorMessage,
  skills,
  unfilteredSkillCount,
  searchQuery,
  searchActive,
  sourceFilterActive,
  canAuthor,
  disabled,
  onOpenComposer,
  onOpenSkill,
}: {
  readonly markTarget: PersonalMarkTarget;
  /** The host only reads a shared folder's skills: they offer the promote. */
  readonly hostRunsEnvironments: boolean | null;
  readonly environmentName: string | null;
  readonly providerLabel: string;
  readonly projectNeedsWorkspace: boolean;
  readonly workspacesLoading: boolean;
  readonly listLoading: boolean;
  readonly listError: boolean;
  readonly listFailure: HostRpcError | null;
  readonly errorMessage: string | null;
  readonly skills: readonly ProviderSkill[];
  readonly unfilteredSkillCount: number;
  readonly searchQuery: string;
  readonly searchActive: boolean;
  readonly sourceFilterActive: boolean;
  readonly canAuthor: boolean;
  readonly disabled: boolean;
  readonly onOpenComposer: () => void;
  readonly onOpenSkill: (skill: ProviderSkill) => void;
}): ReactNode {
  if (projectNeedsWorkspace) {
    return (
      <div className="flex flex-col gap-1 rounded-lg border border-border/60 p-4">
        <div className="text-ui-sm font-medium text-foreground">
          {workspacesLoading ? "Resolving folders…" : "Select a folder"}
        </div>
        <p className="text-ui-xs text-muted-foreground">
          {workspacesLoading
            ? "Resolving folders on this host."
            : "Choose a project folder above to manage project-scoped skills on this host."}
        </p>
      </div>
    );
  }
  if (listLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-ui-xs text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        Loading skills…
      </div>
    );
  }
  if (listError) {
    return (
      <HostReadFailure
        scope="picked"
        error={listFailure}
        form="notice"
        retry={null}
      >
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive">
          {errorMessage}
        </div>
      </HostReadFailure>
    );
  }
  if (unfilteredSkillCount === 0) {
    return (
      <SkillsEmptyState
        canAuthor={canAuthor}
        disabled={disabled}
        onOpenComposer={onOpenComposer}
      />
    );
  }
  if (searchActive && skills.length === 0) {
    return (
      <ProviderListSearchEmptyState
        query={searchQuery}
        resourceLabel="skills"
      />
    );
  }
  if (sourceFilterActive && skills.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border/60 px-4 py-8 text-center">
        <ListFilter className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-ui-xs text-muted-foreground">
          No skills match the current filter.
        </p>
      </div>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {skills.map((skill) => (
        <SkillRow
          key={`${skill.source}:${skill.path}`}
          skill={skill}
          providerLabel={providerLabel}
          markTarget={markTarget}
          hostRunsEnvironments={hostRunsEnvironments}
          environmentName={environmentName}
          onOpen={() => {
            onOpenSkill(skill);
          }}
        />
      ))}
    </ul>
  );
}

/**
 * The empty state teaches the format, because this is the one moment the user
 * is guaranteed to be looking at this tab with nothing else to read.
 *
 * A provider that can neither write nor import says so outright rather than
 * offering an affordance that would fail: some providers only READ skills that
 * something else put on disk, and an empty box with no explanation reads as a
 * broken tab.
 */
function SkillsEmptyState({
  canAuthor,
  disabled,
  onOpenComposer,
}: {
  readonly canAuthor: boolean;
  readonly disabled: boolean;
  readonly onOpenComposer: () => void;
}): ReactNode {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border/60 px-4 py-8 text-center">
      <Sparkles className="size-5 text-muted-foreground" />
      <div className="flex max-w-prose flex-col gap-1">
        <p className="text-ui-sm font-medium text-foreground">
          Skills give agents instructions for a kind of task.
        </p>
        <p className="text-ui-xs text-muted-foreground">
          A skill is a folder with a <code>SKILL.md</code> in it: a short
          description that tells the agent when to reach for it, then the
          instructions it follows.
        </p>
      </div>
      <pre className="w-full max-w-prose overflow-x-auto rounded-md border border-border/60 bg-foreground/3 px-3 py-2 text-left font-mono text-ui-xs text-muted-foreground">
        {EXAMPLE_SKILL_MD}
      </pre>
      {canAuthor ? (
        <Button
          type="button"
          size="xs"
          className="h-7"
          disabled={disabled}
          onClick={onOpenComposer}
        >
          <Plus className="size-3.5" />
          Add a skill
        </Button>
      ) : (
        <p className="max-w-prose text-ui-xs text-muted-foreground">
          This provider reads skills but can&apos;t add them from Traycer. Put a
          skill folder in its skills directory and it will appear here.
        </p>
      )}
    </div>
  );
}

/**
 * Annotated rather than bare: the two frontmatter keys are the entire contract
 * between a skill and the agent, and `description` is the one that decides
 * whether the skill is ever loaded.
 */
const EXAMPLE_SKILL_MD = `---
name: review-pr          # the /command you type
description: Reviews a   # what the agent matches on
  pull request for bugs.
  Use when asked to
  review code or a diff.
---

## When to use this
...instructions the agent follows...`;

/**
 * What the open skill's dialog offers. A skill that is one of the person's
 * settings is changed in Settings ▸ Personal: the host forwards only Remove for it,
 * so edit and update are held off.
 */
function useOpenSkillActions({
  providerId,
  openSkill,
  canEditHere,
  canUpdateHere,
  scope,
  hostRunsEnvironments,
}: {
  readonly providerId: ProviderId;
  readonly openSkill: ProviderSkill | null;
  readonly canEditHere: boolean;
  readonly canUpdateHere: boolean;
  readonly scope: ProviderNativeScope;
  readonly hostRunsEnvironments: boolean | null;
}): {
  readonly personal: boolean;
  readonly editable: boolean;
  readonly updatable: boolean;
  /** A shared folder's skill, which such a host only reads, or may. */
  readonly readOnly: boolean;
} {
  const personal = usePersonalEntryApplied(
    "skills",
    providerId === "antigravity" ? null : (openSkill?.name ?? null),
    scope,
  );
  if (openSkill === null) {
    return { personal, editable: false, updatable: false, readOnly: false };
  }
  // An item this host once installed there is the person's to remove still,
  // which is how its row drains.
  const readOnly =
    hostRunsEnvironments !== false &&
    !personal &&
    isSharedFolderSkill(openSkill);
  return {
    personal,
    editable:
      canEditHere && !personal && !readOnly && skillIsEditable(openSkill),
    updatable:
      canUpdateHere &&
      !personal &&
      !readOnly &&
      skillOriginDisplay(openSkill) !== null,
    readOnly,
  };
}

function skillOpenLabel(skill: ProviderSkill, providerLabel: string): string {
  const badge = skillSourceLabel(skill.source, providerLabel);
  if (skill.conflict === true) {
    return `Open ${skill.name} (${badge}, ${SKILL_CONFLICT_LABEL}: ${SKILL_CONFLICT_TOOLTIP})`;
  }
  return `Open ${skill.name} (${badge})`;
}

function SkillRow({
  skill,
  providerLabel,
  markTarget,
  hostRunsEnvironments,
  environmentName,
  onOpen,
}: {
  readonly skill: ProviderSkill;
  readonly providerLabel: string;
  /** Where the row's Personal mark reads from (`PersonalEntryMark`). */
  readonly markTarget: PersonalMarkTarget;
  readonly hostRunsEnvironments: boolean | null;
  readonly environmentName: string | null;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <li className="flex items-center gap-2">
      <button
        type="button"
        onClick={onOpen}
        // The source belongs IN the name. An `aria-label` replaces every
        // descendant string, so without it the badge and description below are
        // not announced at all - and the protocol deliberately allows the same
        // skill name under `shared`, `provider`, `plugin` and `managed` roots
        // (rows are keyed `source:path`), which would leave a screen reader
        // with several buttons all reading "Open deploy".
        aria-label={skillOpenLabel(skill, providerLabel)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg border border-border/60 px-3 py-2 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {/* No leading tile. A skill is a markdown directory; no provider's
            format carries artwork for one, so anything here would be a glyph
            we invented rather than the skill's own identity. Plugin rows keep
            their tile because plugins DO ship icons. */}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui-sm font-medium text-foreground">
            {skill.name}
          </span>
          {skill.description !== null && skill.description.length > 0 ? (
            <span className="mt-0.5 block truncate text-ui-xs text-muted-foreground">
              {skill.description}
            </span>
          ) : null}
        </span>
        {/* Badges hold one trailing edge across every row - names vary in
            length, so anchoring status here is what keeps it scannable as a
            column instead of drifting with each name. */}
        <span className="flex shrink-0 items-center gap-1.5">
          {skill.conflict === true ? (
            <TooltipWrapper
              label={SKILL_CONFLICT_TOOLTIP}
              side="top"
              sideOffset={4}
              align="center"
            >
              <span
                className={cn(
                  "whitespace-nowrap rounded-full border px-2 py-0.5 font-medium text-ui-xs",
                  SKILL_CONFLICT_TONE,
                )}
              >
                {SKILL_CONFLICT_LABEL}
              </span>
            </TooltipWrapper>
          ) : null}
          <span
            className={cn(
              "whitespace-nowrap rounded-full border px-2 py-0.5 font-medium text-ui-xs",
              SKILL_SOURCE_TONE[skill.source],
            )}
          >
            {skillSourceLabel(skill.source, providerLabel)}
          </span>
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {/* Beside the row, not inside it: the mark can hold its own button. A
          built-in reads "Built-in" alone: it is the environment's or the
          tool's, never one computer's. */}
      <SkillRowAction
        skill={skill}
        markTarget={markTarget}
        hostRunsEnvironments={hostRunsEnvironments}
        environmentName={environmentName}
      />
    </li>
  );
}

/**
 * What sits beside a row: the promote for a shared folder's skill, which the
 * host only reads (at global scope, the one a promote takes), else the Personal
 * mark.
 */
function SkillRowAction({
  skill,
  markTarget,
  hostRunsEnvironments,
  environmentName,
}: {
  readonly skill: ProviderSkill;
  readonly markTarget: PersonalMarkTarget;
  readonly hostRunsEnvironments: boolean | null;
  readonly environmentName: string | null;
}): ReactNode {
  const personal = usePersonalEntryApplied(
    "skills",
    markTarget.providerId === "antigravity" ? null : skill.name,
    markTarget.scope,
  );
  if (skill.source === "managed" || markTarget.providerId === "antigravity") {
    return null;
  }
  if (
    personal ||
    hostRunsEnvironments === false ||
    !isSharedFolderSkill(skill)
  ) {
    return <PersonalEntryMark target={markTarget} name={skill.name} />;
  }
  if (environmentName === null || markTarget.scope !== "global") return null;
  return (
    <AddToPersonalButton
      entryKind="skills"
      providerId={markTarget.providerId}
      name={skill.name}
      environmentName={environmentName}
    />
  );
}

/** Native authoring stays host-local; a team adds room skills by upload. */
function skillWrites(args: {
  readonly caps: ProviderSkillsCapabilities;
  readonly scope: ProviderNativeScope;
  readonly canEdit: boolean;
  readonly team: boolean;
  readonly needsWorkspace: boolean;
}): {
  readonly edit: boolean;
  readonly update: boolean;
  readonly author: boolean;
  readonly removeScopes: readonly ProviderNativeScope[];
} {
  const { caps, scope, canEdit, team, needsWorkspace } = args;
  return {
    edit: canEdit && skillActionAdvertised(caps.actionScopes.edit, scope),
    update: canEdit && skillActionAdvertised(caps.actionScopes.update, scope),
    author:
      canEdit &&
      !team &&
      skillAuthoring(caps, scope).canAuthor &&
      !needsWorkspace,
    removeScopes: canEdit ? caps.actionScopes.remove : [],
  };
}

function skillMutationMessage(error: unknown, fallback: string): string {
  if (error instanceof HostMethodVersionUnsatisfiedError)
    return "Changing skills needs an updated host.";
  return error instanceof Error ? error.message : fallback;
}
