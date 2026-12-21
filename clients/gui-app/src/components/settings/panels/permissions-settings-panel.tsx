/**
 * Docs: see ../SETTINGS.md (Permissions).
 * Update that file whenever this settings surface changes.
 */
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  HostScopeConnecting,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  usePersonalHostScope,
  useHostScopeFor,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  PERMISSIONS_TABS,
  PERMISSIONS_TAB_GROUPS,
  isPermissionsTab,
  permissionsTabForAnchor,
  type PermissionsTab,
} from "@/components/settings/panels/permissions-settings.definitions";
import { ModesTab } from "@/components/settings/panels/permissions/modes-tab";
import { JudgeTab } from "@/components/settings/panels/permissions/judge-tab";
import { RulesTab } from "@/components/settings/panels/permissions/rules-tab";
import { ActivityTab } from "@/components/settings/panels/permissions/activity-tab";
import { AllowedTab } from "@/components/settings/panels/permissions/allowed-tab";
import { useRulesEdit } from "@/components/settings/panels/permissions/rules-edit-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  acknowledgeSettingsOpenIntent,
  settingsOpenIntentHostId,
  useSettingsOpenIntent,
  type SettingsOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";

import {
  useConfigurationSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentHostBinding } from "@/components/settings/environment/environment-host-binding";
import { EnvironmentPolicy } from "@/components/settings/environment/team-permissions";
import { TeamMessageReview } from "@/components/settings/environment/team-message-review";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { BrowserAgentAccessGroup } from "@/components/settings/panels/browser-agent-access-group";
import {
  useEnvironmentHostReadQuery,
  type EnvironmentHostRead,
} from "@/hooks/environment/use-environment-host-read-query";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { PersonalPermissionsComputerStatus } from "@/components/settings/personal/personal-page-frame";
import { UNNAMED_HOST_LABEL } from "@/hooks/agent/use-host-reachability";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";

/**
 * Permissions and Approvals resolve a named computer before mounting a
 * host-scoped editor. Team approvals belong to the selected environment.
 * Account rules use the Local or matching Personal computer, and their drafts
 * live with Settings so switching sections or computers preserves the edit.
 */
type PermissionSettingsSection = "permissions" | "approvals";

export function PermissionsSettingsPanel(): ReactNode {
  return <PermissionSettingsPage section="permissions" />;
}

export function ApprovalsSettingsPanel(): ReactNode {
  return <PermissionSettingsPage section="approvals" />;
}

function PermissionSettingsPage(props: {
  readonly section: PermissionSettingsSection;
}): ReactNode {
  const source = useConfigurationSource();
  // Keyed by configuration: a draft or a write's outcome stays with the
  // configuration it was made in.
  const configurationKey = useConfigurationKey();
  const pick = useEnvironmentPick();
  return source.kind === "pool" ? (
    <TeamPermissionsUnlessMachineAsked
      key={configurationKey}
      section={props.section}
    />
  ) : (
    <LocalPermissionsUnlessMachineAsked
      section={props.section}
      key={pick.kind === "local" ? pick.hostId : configurationKey}
    />
  );
}

function LocalPermissionsUnlessMachineAsked(props: {
  readonly section: PermissionSettingsSection;
}): ReactNode {
  const intent = useSettingsOpenIntent(props.section);
  const pick = useEnvironmentPick();
  const scope = usePersonalHostScope();
  const physicalHostId = useReactiveLocalHostId();
  const hostId = useSettingsEnvironmentPickStore((state) =>
    intent !== null && state.acts === intent.act ? intent.hostId : null,
  );
  const current =
    hostId === null || (pick.kind === "local" && pick.hostId === hostId);
  const client = useHostClientForHostId(hostId);
  const placement = useEnvironmentHostReadQuery(client, hostId, !current);
  const name =
    hostId === null
      ? null
      : (scope.hosts.find((host) => host.hostId === hostId)?.name ??
        UNNAMED_HOST_LABEL);
  const environment =
    placement.kind === "binding" && !placement.query.isError
      ? placement.query.data?.environment
      : undefined;
  useLayoutEffect(() => {
    if (intent === null) return;
    if (intent.hostId !== null && hostId === null) {
      acknowledgeSettingsOpenIntent(intent.id);
      return;
    }
    if (current || name === null) return;
    if (placement.kind === "own_settings") {
      useSettingsEnvironmentPickStore
        .getState()
        .followPick(intent.act, { kind: "local", hostId, hostName: name });
      return;
    }
    if (environment === undefined) return;
    const target =
      environment.ownerKind === "user"
        ? { kind: "personal" as const }
        : { kind: "team" as const, environmentId: environment.environmentId };
    useSettingsEnvironmentPickStore.getState().followPick(intent.act, target);
    if (
      hostId !== physicalHostId ||
      (intent.draft !== null && environment.ownerKind !== "user")
    )
      acknowledgeSettingsOpenIntent(intent.id);
  }, [
    current,
    environment,
    hostId,
    intent,
    name,
    physicalHostId,
    placement.kind,
  ]);
  if (
    !current ||
    (intent !== null && intent.hostId !== null && hostId === null)
  )
    return (
      <PendingPermissionTarget
        section={props.section}
        hostName={name ?? UNNAMED_HOST_LABEL}
        placement={placement}
      />
    );
  return (
    <PermissionSettingsBody
      section={props.section}
      environmentComputer={null}
      accountRules
      description={null}
      physicalScope={null}
    />
  );
}

/**
 * A selected environment keeps its policy and Browser settings available.
 * Named entry points first resolve the target's actual environment.
 */
function useMatchingEnvironmentComputer(
  source: ConfigurationSource,
  physicalHostId: string | null,
  scopeHostId: string | null,
): boolean {
  const client = useHostClientForHostId(physicalHostId);
  const requesterHostId = useRequesterHostId(client);
  const readiness = useReactiveHostReadiness(client);
  const placement = useEnvironmentHostReadQuery(
    client,
    requesterHostId,
    source.kind === "pool" &&
      physicalHostId !== null &&
      requesterHostId !== null,
  );
  return (
    source.kind === "pool" &&
    requesterHostId !== null &&
    requesterHostId === physicalHostId &&
    requesterHostId === scopeHostId &&
    readiness.canExecute &&
    placement.kind === "binding" &&
    !placement.query.isError &&
    placement.query.data?.environment.environmentId === source.environmentId
  );
}

function pendingPermissionIntent(
  intent: SettingsOpenIntent | null,
  hostId: string | null,
  current: boolean,
  undeliverableDraft: boolean,
): boolean {
  return (
    undeliverableDraft ||
    (intent !== null && intent.hostId !== null && hostId === null) ||
    (hostId !== null && !current)
  );
}

function teamPermissionTarget(props: {
  source: ConfigurationSource;
  intent: SettingsOpenIntent | null;
  hostId: string | null;
  physicalHostId: string | null;
  matchingComputer: boolean;
  placement: EnvironmentHostRead;
}) {
  const {
    source,
    intent,
    hostId,
    physicalHostId,
    matchingComputer,
    placement,
  } = props;
  const environment =
    placement.kind === "binding" && !placement.query.isError
      ? placement.query.data?.environment
      : undefined;
  const current =
    hostId !== null &&
    hostId === physicalHostId &&
    (matchingComputer ||
      (source.kind === "pool" &&
        environment?.environmentId === source.environmentId));
  const undeliverableDraft =
    current &&
    intent !== null &&
    intent.draft !== null &&
    (!matchingComputer ||
      (source.kind === "pool" && source.configuration === "team"));
  const pending = pendingPermissionIntent(
    intent,
    hostId,
    current,
    undeliverableDraft,
  );
  return { environment, current, undeliverableDraft, pending };
}

function useTeamPermissionsIntent(
  source: ConfigurationSource,
  physicalHostId: string | null,
  matchingComputer: boolean,
  section: PermissionSettingsSection,
) {
  const intent = useSettingsOpenIntent(section);
  const scope = usePersonalHostScope();
  // An open superseded by a later act names no machine: the team stays.
  const hostId = useSettingsEnvironmentPickStore((state) =>
    intent !== null && state.acts === intent.act ? intent.hostId : null,
  );
  const intentClient = useHostClientForHostId(hostId);
  const intentPlacement = useEnvironmentHostReadQuery(
    intentClient,
    hostId,
    hostId !== null,
  );
  const act = intent?.act ?? 0;
  const hostName =
    hostId === null
      ? null
      : (scope.hosts.find((host) => host.hostId === hostId)?.name ??
        UNNAMED_HOST_LABEL);
  // Under a team pick the scope is this window's own machine.
  const windowHostId = physicalHostId;
  const {
    environment: intendedEnvironment,
    current: intendedComputerIsCurrent,
    undeliverableDraft,
    pending,
  } = teamPermissionTarget({
    source,
    intent,
    hostId,
    physicalHostId,
    matchingComputer,
    placement: intentPlacement,
  });
  const intendedComputerIsLocal = intentPlacement.kind === "own_settings";
  // As the open's act: a pick made since the open stays.
  useLayoutEffect(() => {
    if (intent === null) return;
    if (undeliverableDraft) {
      acknowledgeSettingsOpenIntent(intent.id);
      return;
    }
    if (intent.hostId !== null && hostId === null) {
      acknowledgeSettingsOpenIntent(intent.id);
      return;
    }
    if (hostId === null || hostName === null || intendedComputerIsCurrent)
      return;
    if (intendedComputerIsLocal) {
      useSettingsEnvironmentPickStore
        .getState()
        .followPick(act, { kind: "local", hostId, hostName });
      return;
    }
    if (intendedEnvironment === undefined) return;
    const target =
      intendedEnvironment.ownerKind === "user"
        ? { kind: "personal" as const }
        : {
            kind: "team" as const,
            environmentId: intendedEnvironment.environmentId,
          };
    useSettingsEnvironmentPickStore.getState().followPick(act, target);
    if (
      hostId !== windowHostId ||
      (intent.draft !== null && intendedEnvironment.ownerKind !== "user")
    )
      acknowledgeSettingsOpenIntent(intent.id);
  }, [
    hostId,
    hostName,
    intendedComputerIsCurrent,
    intendedComputerIsLocal,
    intendedEnvironment,
    undeliverableDraft,
    windowHostId,
    source,
    act,
    intent,
  ]);
  return {
    pending,
    hostName: hostName ?? UNNAMED_HOST_LABEL,
    placement: intentPlacement,
  };
}

function TeamPermissionsUnlessMachineAsked(props: {
  readonly section: PermissionSettingsSection;
}): ReactNode {
  const source = useConfigurationSource();
  const name = useConfigurationName();
  const physicalHostId = useReactiveLocalHostId();
  const physicalSelection = useMemo(
    () => ({
      scopedHostId: physicalHostId,
      setScopedHostId: ignoreScopeChange,
      defaultsToFirstHost: false,
      offlineReadsAway: true,
    }),
    [physicalHostId],
  );
  const physicalScope = useHostScopeFor(physicalSelection);
  const matchingComputer = useMatchingEnvironmentComputer(
    source,
    physicalHostId,
    physicalScope.hostId,
  );
  const target = useTeamPermissionsIntent(
    source,
    physicalHostId,
    matchingComputer,
    props.section,
  );
  if (target.pending) {
    return (
      <PendingPermissionTarget
        section={props.section}
        hostName={target.hostName}
        placement={target.placement}
      />
    );
  }
  const page = (
    <PermissionSettingsBody
      section={props.section}
      environmentComputer={matchingComputer}
      physicalScope={physicalScope}
      description={
        source.kind === "pool" && source.configuration === "team"
          ? `What agents may do without asking, on every host running ${name}.`
          : PERSONAL_PERMISSIONS_DESCRIPTION
      }
      accountRules={
        source.kind === "pool" &&
        source.configuration === "personal" &&
        matchingComputer
      }
    />
  );
  return (
    <PersonalPermissionsComputerStatus
      section={props.section}
      active={
        source.kind === "pool" &&
        source.configuration === "personal" &&
        matchingComputer
      }
      scope={physicalScope}
    >
      {page}
    </PersonalPermissionsComputerStatus>
  );
}

function PendingPermissionTarget(props: {
  readonly section: PermissionSettingsSection;
  readonly hostName: string;
  readonly placement: EnvironmentHostRead;
}): ReactNode {
  const placement = props.placement;
  let retry: (() => void) | null = null;
  if (placement.kind === "failed") retry = placement.retry;
  else if (placement.kind === "binding" && placement.query.isError)
    retry = () => void placement.query.refetch();
  return (
    <SettingsPanelShell
      title={props.section === "approvals" ? "Approvals" : "Permissions"}
    >
      {retry === null ? (
        <HostScopeConnecting hostName={props.hostName} />
      ) : (
        <TeamReadFailed
          message="Couldn't read this computer's environment."
          onRetry={retry}
        />
      )}
    </SettingsPanelShell>
  );
}

function ignoreScopeChange(_hostId: string | null): void {}

/**
 * The Browser tab reads the ambient binding. A Local row re-provides it to
 * that computer.
 */
function PermissionsBrowserAgentAccess(): ReactNode {
  return (
    <EnvironmentHostBinding>
      <BrowserAgentAccessGroup />
    </EnvironmentHostBinding>
  );
}

const PERSONAL_PERMISSIONS_DESCRIPTION =
  "What your agents may do without asking, on every computer and sandbox running Personal.";

function permissionsDescription(pick: EnvironmentPick): string {
  return pick.kind === "personal"
    ? PERSONAL_PERMISSIONS_DESCRIPTION
    : "How much an agent may do on its own, and who reviews the rest.";
}

function permissionTabs(
  environmentComputer: boolean | null,
  accountRules: boolean,
  tab: PermissionsTab,
): {
  readonly tabs: readonly PermissionsTab[];
  readonly shownTab: PermissionsTab;
} {
  const tabs = PERMISSIONS_TABS.filter(
    (value) =>
      environmentComputer === null ||
      ((value !== "activity" || accountRules || environmentComputer) &&
        ((value !== "judge" && value !== "allowed") || environmentComputer)),
  );
  return { tabs, shownTab: tabs.includes(tab) ? tab : "modes" };
}

/** Keep the Browser tab mounted after its first visit. */
function usePermissionsTabState(scopeHostId: string | null) {
  const intent = useSettingsOpenIntent("permissions");
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  const [tab, setTab] = useState<PermissionsTab>("modes");
  const [browserVisited, setBrowserVisited] = useState(false);
  const [appliedIntentId, setAppliedIntentId] = useState<number | null>(null);
  const [appliedRevealAt, setAppliedRevealAt] = useState<number | null>(null);

  // The intent, applied once per arm during render so the requested tab is the
  // first one drawn.
  if (intent !== null && intent.id !== appliedIntentId) {
    setAppliedIntentId(intent.id);
    if (isPermissionsTab(intent.tab)) {
      setTab(intent.tab);
    }
  }
  // A settings-search landing on a tab trigger, or on the Modes row, opens
  // that tab. Keyed by the request's time, so clicking one result twice (a
  // second request for the same anchor) opens it again.
  if (
    pendingReveal !== null &&
    pendingReveal.section === "permissions" &&
    pendingReveal.requestedAt !== appliedRevealAt
  ) {
    setAppliedRevealAt(pendingReveal.requestedAt);
    const revealTab = permissionsTabForAnchor(pendingReveal.anchor);
    if (revealTab !== null) setTab(revealTab);
  }
  if (tab === "browser" && !browserVisited) setBrowserVisited(true);
  // Move the Settings scope before the newly selected tab paints.
  useLayoutEffect(() => {
    if (intent === null) return;
    carryViewedHostIntoSettingsScope(settingsOpenIntentHostId(intent));
    acknowledgeSettingsOpenIntent(intent.id);
  }, [intent]);
  // Until then the gated bodies hold, so none of them mounts - and starts a
  // read - against the machine the page is about to leave. Compared with the
  // machine the scope RESOLVES to, not the pin: an intent naming the machine
  // Settings already follows moves nothing, and holding would unmount every
  // body for a frame.
  const scopePending =
    intent !== null && intent.hostId !== null && intent.hostId !== scopeHostId;
  return { tab, setTab, browserVisited, scopePending };
}

interface PermissionSettingsBodyProps {
  readonly environmentComputer: boolean | null;
  readonly accountRules: boolean;
  readonly description: string | null;
  readonly physicalScope: HostScope | null;
}

function PermissionSettingsBody(
  props: PermissionSettingsBodyProps & {
    readonly section: PermissionSettingsSection;
  },
): ReactNode {
  const personalScope = usePersonalHostScope();
  const scope = props.physicalScope ?? personalScope;
  if (props.section === "approvals")
    return <ApprovalsBody scope={scope} accountRules={props.accountRules} />;
  return <HostPermissionsSettingsPanel {...props} scope={scope} />;
}

function ApprovalsBody(props: {
  readonly scope: HostScope;
  readonly accountRules: boolean;
}): ReactNode {
  const source = useConfigurationSource();
  const teamPolicy = source.kind === "pool" && source.configuration === "team";
  const intent = useSettingsOpenIntent("approvals");
  const rules = useRulesEdit();
  const { enqueueIntentDraft } = rules;
  useLayoutEffect(() => {
    if (intent === null) return;
    carryViewedHostIntoSettingsScope(settingsOpenIntentHostId(intent));
    if (intent.draft !== null && props.accountRules)
      enqueueIntentDraft(intent.id, intent.draft);
    acknowledgeSettingsOpenIntent(intent.id);
  }, [intent, enqueueIntentDraft, props.accountRules]);
  const scopePending =
    intent !== null &&
    intent.hostId !== null &&
    intent.hostId !== props.scope.hostId;

  return (
    <SettingsPanelShell
      title="Approvals"
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className="flex flex-col gap-6">
        {teamPolicy ? <EnvironmentPolicy /> : null}
        <TeamMessageReview />
        {props.accountRules && !scopePending ? (
          <PermissionsHostGate scope={props.scope}>
            <RulesTab
              active
              drafts={rules.edit.drafts}
              onDraftsConsumed={rules.onDraftsConsumed}
              snapshot={rules.edit.snapshot}
              onSnapshot={rules.onSnapshot}
            />
          </PermissionsHostGate>
        ) : null}
        {!teamPolicy && !props.accountRules ? (
          <p className="text-ui-sm text-muted-foreground">
            Open Approvals on a computer running Personal to edit your rules.
          </p>
        ) : null}
      </div>
    </SettingsPanelShell>
  );
}

/** The common Permissions tabs, with host bodies gated by placement. */
function HostPermissionsSettingsPanel(
  props: PermissionSettingsBodyProps & {
    readonly scope: HostScope;
  },
): ReactNode {
  const scope = props.scope;
  const { enqueueDraft } = useRulesEdit();
  const pick = useEnvironmentPick();
  const isMobile = useIsMobileViewport();
  const { tab, setTab, browserVisited, scopePending } = usePermissionsTabState(
    scope.hostId,
  );
  const { tabs, shownTab } = permissionTabs(
    props.environmentComputer,
    props.accountRules,
    tab,
  );

  const gated = (body: ReactNode): ReactNode =>
    scopePending ? null : (
      <PermissionsHostGate scope={scope}>{body}</PermissionsHostGate>
    );
  const contentLabel = (value: PermissionsTab) =>
    isMobile
      ? {
          "aria-labelledby": undefined,
          "aria-label": PERMISSIONS_TAB_GROUPS[value].label,
        }
      : {};

  return (
    <SettingsPanelShell
      title="Permissions"
      description={props.description ?? permissionsDescription(pick)}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <Tabs
        value={shownTab}
        onValueChange={(next) => {
          if (isPermissionsTab(next)) setTab(next);
        }}
        className="gap-0"
      >
        {isMobile ? (
          <PermissionsTabSelect tab={shownTab} tabs={tabs} onSelect={setTab} />
        ) : (
          <TabsList
            variant="line"
            className="h-auto w-full max-w-full shrink-0 flex-wrap justify-start"
          >
            {tabs.map((value) => (
              <TabsTrigger
                key={value}
                value={value}
                className="flex-none"
                data-settings-anchor={
                  PERMISSIONS_TAB_GROUPS[value].anchor ?? undefined
                }
                data-testid={`permissions-tab-${value}`}
              >
                {PERMISSIONS_TAB_GROUPS[value].label}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        <TabsContent value="modes" className="pt-5" {...contentLabel("modes")}>
          <ModesTab />
        </TabsContent>
        <TabsContent value="judge" className="pt-5" {...contentLabel("judge")}>
          {props.environmentComputer !== false ? gated(<JudgeTab />) : null}
        </TabsContent>
        <TabsContent
          value="activity"
          className="pt-5"
          {...contentLabel("activity")}
        >
          {/* A team computer lists only the caller's own chats' decisions,
              and has no account rules for "Allow from now on…" to draft. */}
          {props.accountRules || props.environmentComputer === true
            ? gated(
                <ActivityTab
                  onAllowFromNowOn={
                    props.accountRules
                      ? (draft) => {
                          if (navigateToSettingsSection("approvals"))
                            enqueueDraft(draft);
                        }
                      : null
                  }
                  onFixInJudge={() => setTab("judge")}
                />,
              )
            : null}
        </TabsContent>
        <TabsContent
          value="allowed"
          className="pt-5"
          {...contentLabel("allowed")}
        >
          {props.environmentComputer !== false ? gated(<AllowedTab />) : null}
        </TabsContent>
        <TabsContent
          value="browser"
          forceMount={browserVisited ? true : undefined}
          className="pt-5 data-[state=inactive]:hidden"
          {...contentLabel("browser")}
        >
          <PermissionsBrowserAgentAccess />
        </TabsContent>
      </Tabs>
    </SettingsPanelShell>
  );
}

function PermissionsHostGate(props: {
  readonly scope: HostScope;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <HostScopeGate
      scope={props.scope}
      skeleton={<HostScopeConnecting hostName={props.scope.hostLabel} />}
    >
      {props.children}
    </HostScopeGate>
  );
}

/**
 * The phone presentation of the tab bar: one dropdown naming the active tab,
 * as the Providers panel does, because a wrapped line bar is two ragged rows
 * of chrome on a phone. Its trigger carries the ACTIVE tab's search anchor -
 * the tab triggers do not exist here, and a search landing switches the tab
 * before it looks for the anchor, so the one it asks for is always the one
 * this trigger carries.
 */
function PermissionsTabSelect(props: {
  readonly tab: PermissionsTab;
  readonly tabs: readonly PermissionsTab[];
  readonly onSelect: (tab: PermissionsTab) => void;
}): ReactNode {
  return (
    <Select
      value={props.tab}
      onValueChange={(value) => {
        if (isPermissionsTab(value)) props.onSelect(value);
      }}
    >
      <SelectTrigger
        aria-label="Section"
        className="w-full shrink-0"
        data-settings-anchor={
          PERMISSIONS_TAB_GROUPS[props.tab].anchor ?? undefined
        }
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {props.tabs.map((value) => (
          <SelectItem key={value} value={value}>
            {PERMISSIONS_TAB_GROUPS[value].label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
