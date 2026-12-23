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
import type { EnvironmentPick } from "@/lib/settings-environment-pages";

/**
 * Settings ▸ Permissions: which mode, who reviews, what rules, what happened,
 * what is allowed in a conversation, and whether agents get the in-app
 * browser - one tab per question, in that order.
 *
 * Modes is app-scoped. A selected environment's Rules and Browser use its
 * service values; Judge and Allowed appear only on a reachable matching
 * computer. Local
 * retains the host's account Rules and Activity. A matching Personal computer
 * retains those account-scoped paths as well. HostScopeGate wraps host bodies,
 * never the page or its tab triggers.
 *
 * The open intent selects a tab, hands a prepared rule to Rules, and names the
 * machine the caller had in mind. Its environment is resolved before a
 * computer-specific body mounts; only the matching computer offers Judge.
 *
 * The Rules edit lives with this window's Settings, not with the page
 * (`rules-edit-store.ts`), keyed by the signed-in account alone. The policy is
 * the account's - traycer-server stores it and every machine reads the same
 * one - so a switch of machine re-keys the editor under `HostScopeGate` but
 * must not lose an unsaved edit: the remounted editor resumes from the stored
 * copy and re-takes its opening read on the machine now showing. Leaving
 * Permissions for another section, the modal's remount when theme editing
 * releases it, a promotion to the Settings tab, and that tab's eviction all
 * replace this page, and none of them touches the edit. Only a switch of
 * account, Discard, or closing Settings drops it.
 */
export function PermissionsSettingsPanel(): ReactNode {
  const source = useConfigurationSource();
  // Keyed by configuration: a draft or a write's outcome stays with the
  // configuration it was made in.
  const configurationKey = useConfigurationKey();
  const pick = useEnvironmentPick();
  return source.kind === "pool" ? (
    <TeamPermissionsUnlessMachineAsked key={configurationKey} />
  ) : (
    <LocalPermissionsUnlessMachineAsked
      key={pick.kind === "local" ? pick.hostId : configurationKey}
    />
  );
}

function LocalPermissionsUnlessMachineAsked(): ReactNode {
  const intent = useSettingsOpenIntent("permissions");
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
        hostName={name ?? UNNAMED_HOST_LABEL}
        placement={placement}
      />
    );
  return (
    <HostPermissionsSettingsPanel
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
) {
  const intent = useSettingsOpenIntent("permissions");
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

function TeamPermissionsUnlessMachineAsked(): ReactNode {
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
  );
  if (target.pending) {
    return (
      <PendingPermissionTarget
        hostName={target.hostName}
        placement={target.placement}
      />
    );
  }
  const page = (
    <HostPermissionsSettingsPanel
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
  readonly hostName: string;
  readonly placement: EnvironmentHostRead;
}): ReactNode {
  const placement = props.placement;
  let retry: (() => void) | null = null;
  if (placement.kind === "failed") retry = placement.retry;
  else if (placement.kind === "binding" && placement.query.isError)
    retry = () => void placement.query.refetch();
  return (
    <SettingsPanelShell title="Permissions">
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
  teamPolicy: boolean,
  tab: PermissionsTab,
): {
  readonly tabs: readonly PermissionsTab[];
  readonly shownTab: PermissionsTab;
} {
  const tabs = PERMISSIONS_TABS.filter(
    (value) =>
      environmentComputer === null ||
      ((value !== "activity" || accountRules || environmentComputer) &&
        (value !== "rules" || accountRules || teamPolicy) &&
        ((value !== "judge" && value !== "allowed") || environmentComputer)),
  );
  return { tabs, shownTab: tabs.includes(tab) ? tab : "modes" };
}

/** Keep a visited editor and a pending intent with this selected page. */
function usePermissionsTabState(
  scopeHostId: string | null,
  accountRules: boolean,
) {
  const intent = useSettingsOpenIntent("permissions");
  const pendingReveal = useSettingsSearchStore((state) => state.pendingReveal);
  const [tab, setTab] = useState<PermissionsTab>("modes");
  const [rulesVisited, setRulesVisited] = useState(false);
  const [browserVisited, setBrowserVisited] = useState(false);
  const [appliedIntentId, setAppliedIntentId] = useState<number | null>(null);
  const [appliedRevealAt, setAppliedRevealAt] = useState<number | null>(null);
  const rules = useRulesEdit();
  const { enqueueIntentDraft } = rules;

  // The intent, applied once per arm during render so the requested tab is the
  // first one drawn. A draft always means Rules, whatever else was asked; the
  // draft itself is queued below, with the acknowledgement.
  if (intent !== null && intent.id !== appliedIntentId) {
    setAppliedIntentId(intent.id);
    if (intent.draft !== null) {
      setTab("rules");
    } else if (isPermissionsTab(intent.tab)) {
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
  // Rules starts its read when it mounts, so it mounts on its first visit -
  // a draft handed to it is one - and stays mounted from then on.
  if (tab === "rules" && !rulesVisited) setRulesVisited(true);
  if (tab === "browser" && !browserVisited) setBrowserVisited(true);
  // The intent's machine becomes the Settings scope before paint, its draft is
  // queued, and the intent is spent. The draft goes to the Rules edit, a store
  // this page does not own, so it is queued here rather than during render (a
  // render may only adjust its own component's state), and before paint.
  // LAYOUT, so the host-scoped bodies below never paint a frame of the
  // previous machine.
  useLayoutEffect(() => {
    if (intent === null) return;
    carryViewedHostIntoSettingsScope(settingsOpenIntentHostId(intent));
    if (intent.draft !== null && accountRules)
      enqueueIntentDraft(intent.id, intent.draft);
    acknowledgeSettingsOpenIntent(intent.id);
  }, [intent, enqueueIntentDraft, accountRules]);
  // Until then the gated bodies hold, so none of them mounts - and starts a
  // read - against the machine the page is about to leave. Compared with the
  // machine the scope RESOLVES to, not the pin: an intent naming the machine
  // Settings already follows moves nothing, and holding would unmount every
  // body for a frame.
  const scopePending =
    intent !== null && intent.hostId !== null && intent.hostId !== scopeHostId;
  return { tab, setTab, rules, rulesVisited, browserVisited, scopePending };
}

/** The common Permissions tabs, with host bodies gated by placement. */
function HostPermissionsSettingsPanel(props: {
  readonly environmentComputer: boolean | null;
  readonly accountRules: boolean;
  readonly description: string | null;
  readonly physicalScope: HostScope | null;
}): ReactNode {
  const personalScope = usePersonalHostScope();
  const scope = props.physicalScope ?? personalScope;
  const source = useConfigurationSource();
  const teamPolicy = source.kind === "pool" && source.configuration === "team";
  const pick = useEnvironmentPick();
  const isMobile = useIsMobileViewport();
  const { tab, setTab, rules, rulesVisited, browserVisited, scopePending } =
    usePermissionsTabState(scope.hostId, props.accountRules);
  const { enqueueDraft } = rules;
  const { tabs, shownTab } = permissionTabs(
    props.environmentComputer,
    props.accountRules,
    teamPolicy,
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
        {/* Mounted while hidden once visited, so a save in flight - whose
            answer re-seeds the editor - survives a look at another tab; the
            edit itself lives with Settings (`rules-edit-store.ts`). Never
            before the first visit, so opening on another tab starts no Rules
            read. Radix leaves a force-mounted pane visible, hence the class. */}
        <TabsContent
          value="rules"
          forceMount={rulesVisited ? true : undefined}
          className="pt-5 data-[state=inactive]:hidden"
          {...contentLabel("rules")}
        >
          <div className="flex flex-col gap-6">
            {teamPolicy ? <EnvironmentPolicy /> : null}
            {props.accountRules
              ? gated(
                  <RulesTab
                    active={tab === "rules"}
                    drafts={rules.edit.drafts}
                    onDraftsConsumed={rules.onDraftsConsumed}
                    snapshot={rules.edit.snapshot}
                    onSnapshot={rules.onSnapshot}
                  />,
                )
              : null}
          </div>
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
                          setTab("rules");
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
          {props.environmentComputer !== false
            ? gated(
                <AllowedTab
                  onViewRules={
                    tabs.includes("rules") ? () => setTab("rules") : null
                  }
                />,
              )
            : null}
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
