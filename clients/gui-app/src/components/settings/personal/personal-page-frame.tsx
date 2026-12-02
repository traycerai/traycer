import type { ReviewHeldEntry } from "@traycer-clients/shared/environment/environment-review";
import { useContext, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentNotice,
  LocalOverride,
} from "@traycer/protocol/host/environment-schemas";
import {
  NO_NOTICES,
  NO_OVERRIDES,
  NO_REVIEW,
  PersonalPageContext,
} from "@/components/settings/personal/personal-page-context";
import { PersonalPageNotices } from "@/components/settings/personal/personal-page-notices";
import { SecretsHeaderDetails } from "@/components/settings/secrets/secrets-header-details";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { TeamOwnedLine } from "@/components/settings/host-scope/team-owned-line";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { HostMinimumVersionGate } from "@/components/settings/host-scope/host-scope-gate";
import {
  PERMISSIONS_HELD_KINDS,
  personalPageHeldKinds,
  personalPageItemKinds,
  UPDATE_HOST_TEXT,
  type PersonalHostState,
} from "@/components/settings/personal/personal-page-status";
import {
  useEnvironmentLocalOverridesRead,
  useEnvironmentNoticesRead,
  useEnvironmentReviewRead,
  useEnvironmentStatusRead,
} from "@/hooks/environment/use-environment-reads";
import { useRereadConfigurationOnFocus } from "@/hooks/environment/use-reread-configuration-on-focus";
import { useRereadHostReadsOnFocus } from "@/hooks/environment/use-reread-host-reads-on-focus";
import { useRereadOnStaleWrite } from "@/hooks/environment/use-reread-on-stale-write";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import type { HostRpcRegistry } from "@/lib/host";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import {
  ConfigurationSourceBoundary,
  type CloudConfigurationTarget,
} from "@/components/settings/environment/configuration-source-boundary";
import { hostRunsPersonal } from "@/components/settings/environment/environment-picker-model";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { UnresolvedEnvironmentPage } from "@/components/settings/environment/unresolved-environment-page";
import { GoneTeamPickUpkeep } from "@/components/settings/environment/configuration-source-boundary";
import { useTeamEnvironmentReviewRead } from "@/hooks/environment/use-team-environment-review";
import { environmentReadData } from "@/hooks/environment/environment-read-data";

interface WindowHostEnvironment {
  readonly state: PersonalHostState;
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostName: string;
  readonly localOverrides: readonly LocalOverride[];
  readonly notices: readonly EnvironmentNotice[];
  readonly review: readonly ReviewHeldEntry[];
}

/**
 * Read through the window's own host, like every Personal page. Only a page
 * whose entries can be kept on this computer reads its local overrides.
 */
function useWindowHostEnvironmentState(
  kinds: ReadonlySet<string>,
  readsLocalOverrides: boolean,
): WindowHostEnvironment {
  const scope = usePersonalHostScope();
  const status = useEnvironmentStatusRead(scope.client, scope.hostId, true);
  const overrides = useEnvironmentLocalOverridesRead(
    scope.client,
    scope.hostId,
    readsLocalOverrides,
  );
  let state: PersonalHostState = { kind: "unknown" };
  if (status.supported === false) state = { kind: "unsupported" };
  else if (status.data !== null) {
    state =
      status.data.principal === null
        ? { kind: "not-set-up" }
        : { kind: "ready", status: status.data };
  }
  // Notices and "needs you" rows are the person's own settings' facts: none
  // on a host without them, or on a team's host.
  const personal =
    state.kind === "ready" && state.status.principal?.kind === "personal";
  const notices = useEnvironmentNoticesRead(personal);
  const review = useEnvironmentReviewRead(scope.client, scope.hostId, personal);
  return {
    state,
    hostId: scope.hostId,
    client: scope.client,
    hostName: scope.hostLabel,
    localOverrides: overrides.data?.overrides ?? NO_OVERRIDES,
    notices: personal
      ? ofKinds(notices.data?.notices ?? NO_NOTICES, kinds)
      : NO_NOTICES,
    review: personal
      ? ofKinds(review.data?.entries ?? NO_REVIEW, kinds)
      : NO_REVIEW,
  };
}

function ofKinds<Entry extends { readonly kind: string }>(
  entries: readonly Entry[],
  kinds: ReadonlySet<string>,
): readonly Entry[] {
  return entries.some((entry) => !kinds.has(entry.kind))
    ? entries.filter((entry) => kinds.has(entry.kind))
    : entries;
}

/** The team a host's settings belong to, or `null` for the person's own. */
function teamNameOf(state: PersonalHostState): string | null {
  if (state.kind !== "ready") return null;
  const { principal } = state.status;
  return principal?.kind === "team" ? principal.teamName : null;
}

/**
 * Wraps a Personal page: on a host whose version predates these settings,
 * the read-only rendering the flows give it: the page shows the host's own
 * values and takes no edits until the host is updated.
 *
 * Which source an Environment page reads is decided here, one rule per pick:
 * a team reads the cloud; a Local row reads that computer's own pages;
 * Personal reads the cloud unless the window's host runs Personal
 * (`hostRunsPersonal`, the dropdown's own rule), when that host's pages stay;
 * MCP servers and Skills read the cloud on Personal always.
 *
 * Mounted once per page by `SettingsPanelForSection`, which both settings
 * surfaces render through, so neither can show a Personal page without it.
 */
export function PersonalPageFrame(props: {
  readonly section: SettingsSectionId;
  readonly children: ReactNode;
}): ReactNode {
  const pick = useEnvironmentPick();
  const environmentPage = SETTINGS_SECTIONS.some(
    (section) => section.id === props.section && section.group === "personal",
  );
  if (pick.kind === "unresolved" && environmentPage) {
    return <UnresolvedEnvironmentPage />;
  }
  if (pick.kind === "team" && environmentPage) {
    return (
      <CloudPageFrame
        key={pick.environmentId}
        section={props.section}
        pick={pick}
        target={{ kind: "team", environmentId: pick.environmentId }}
      >
        {props.children}
      </CloudPageFrame>
    );
  }
  if (pick.kind === "personal" && CLOUD_ONLY_SECTIONS.has(props.section)) {
    return (
      <CloudPageFrame
        section={props.section}
        pick={pick}
        target={{ kind: "personal" }}
      >
        {props.children}
      </CloudPageFrame>
    );
  }
  if (pick.kind === "personal" && environmentPage) {
    return (
      <PersonalSourceFrame section={props.section} pick={pick}>
        {props.children}
      </PersonalSourceFrame>
    );
  }
  return (
    <HostPageFrame section={props.section}>
      {pick.kind === "team" ? (
        <GoneTeamPickUpkeep
          key={pick.environmentId}
          environmentId={pick.environmentId}
        />
      ) : null}
      {props.children}
    </HostPageFrame>
  );
}

/**
 * Pages Personal reads from the cloud even when the window's host runs it:
 * no host serves an environment-wide form of them, only each provider's own.
 */
const CLOUD_ONLY_SECTIONS: ReadonlySet<SettingsSectionId> = new Set([
  "mcp-servers",
  "skills",
]);

/**
 * Personal from the cloud, or from the window's host when it runs Personal.
 * Nothing renders while that host's status is unknown: a guess would show
 * one source's values and then swap to the other's.
 */
function PersonalSourceFrame(props: {
  readonly section: SettingsSectionId;
  readonly pick: EnvironmentPick;
  readonly children: ReactNode;
}): ReactNode {
  const runs = useWindowHostRunsPersonal();
  if (runs === null) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="personal-source-loading"
        variant={undefined}
        tone="muted"
      />
    );
  }
  if (runs) {
    return (
      <HostPageFrame section={props.section}>{props.children}</HostPageFrame>
    );
  }
  return (
    <CloudPageFrame
      section={props.section}
      pick={props.pick}
      target={{ kind: "personal" }}
    >
      {props.children}
    </CloudPageFrame>
  );
}

/**
 * Whether the window's host runs Personal; `null` while it is unknown: no
 * handshake yet, or a host that serves `environment.status` and has not
 * answered. A window with no host runs nothing, and neither does one whose
 * host cannot be reached: its pages read the cloud rather than wait for a
 * handshake that cannot happen.
 */
function useWindowHostRunsPersonal(): boolean | null {
  const scope = usePersonalHostScope();
  const status = useEnvironmentStatusRead(scope.client, scope.hostId, true);
  const version = useHostNegotiatedMethodVersion(
    scope.client,
    "environment.status",
  );
  if (scope.hostId === null) return false;
  if (scope.status === "unreachable" || scope.status === "vanished")
    return false;
  if (version === null) return null;
  if (version !== false && status.data === null && !status.isError) {
    return null;
  }
  return hostRunsPersonal(
    { hostId: scope.hostId, name: scope.hostLabel },
    status.data,
    version,
  );
}

/** A page whose source is a host's own: Personal on its host, or a Local row. */
function HostPageFrame(props: {
  readonly section: SettingsSectionId;
  readonly children: ReactNode;
}): ReactNode {
  const pick = useEnvironmentPick();
  const computerPage = SETTINGS_SECTIONS.some(
    (section) =>
      section.id === props.section &&
      (section.group === "personal" || section.group === "host"),
  );
  const content = <HostPageContents {...props} />;
  return pick.kind === "local" && computerPage ? (
    <LocalComputerPageGate>{content}</LocalComputerPageGate>
  ) : (
    content
  );
}

function LocalComputerPageGate(props: {
  readonly children: ReactNode;
}): ReactNode {
  const scope = usePersonalHostScope();
  return (
    <HostMinimumVersionGate host={scope.host}>
      {props.children}
    </HostMinimumVersionGate>
  );
}

function HostPageContents(props: {
  readonly section: SettingsSectionId;
  readonly children: ReactNode;
}): ReactNode {
  const pick = useEnvironmentPick();
  // A Local row's settings are its computer's own, and no status reports
  // their revision: they are reread on focus.
  useRereadHostReadsOnFocus(pick.kind === "local" ? pick.hostId : null);
  const kinds = personalPageItemKinds(props.section);
  if (
    kinds === null &&
    props.section !== "permissions" &&
    props.section !== "secrets" &&
    props.section !== "members"
  )
    return props.children;
  if (kinds === null && props.section === "permissions")
    return (
      <PermissionsHeldFrame section={props.section}>
        {props.children}
      </PermissionsHeldFrame>
    );
  if (kinds === null)
    return (
      <PersonalPageContext.Provider
        value={{
          section: props.section,
          pick,
          state: { kind: "unknown" },
          hostName: "",
          hostId: null,
          client: null,
          localOverrides: NO_OVERRIDES,
          notices: NO_NOTICES,
          review: NO_REVIEW,
        }}
      >
        {props.children}
      </PersonalPageContext.Provider>
    );
  return (
    <PersonalPageFrameForKinds section={props.section} kinds={kinds}>
      {props.children}
    </PersonalPageFrameForKinds>
  );
}

/**
 * Permissions through the window's host. The page is not one item kind's, so
 * the page stays editable; its Browser tab saves `browser_agent_access`, and
 * `PersonalReadOnlyRegion` locks that tab as the frame locks a page. Its holds
 * and notices are listed as any page's.
 */
function PermissionsHeldFrame(props: {
  readonly section: SettingsSectionId;
  readonly children: ReactNode;
}): ReactNode {
  const pick = useEnvironmentPick();
  const environment = useWindowHostEnvironmentState(
    PERMISSIONS_HELD_KINDS,
    false,
  );
  return (
    <PersonalPageContext.Provider
      value={{ ...environment, section: props.section, pick }}
    >
      {props.children}
    </PersonalPageContext.Provider>
  );
}

/** A page read from the cloud, behind the configuration's boundary. */
function CloudPageFrame(props: {
  readonly section: SettingsSectionId;
  readonly pick: EnvironmentPick;
  readonly target: CloudConfigurationTarget;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ConfigurationSourceBoundary target={props.target} section={props.section}>
      <TeamPageFrame section={props.section} pick={props.pick}>
        {props.children}
      </TeamPageFrame>
    </ConfigurationSourceBoundary>
  );
}

/**
 * Cloud-read pages never read the window host's Personal notices or values.
 * Their boundary watches the authoritative configuration revision, including
 * teams with zero hosts. Focus and stale-write recovery also refresh receipt
 * and room reads whose changes do not move that apply position.
 */
function TeamPageFrame(props: {
  readonly section: SettingsSectionId;
  readonly pick: EnvironmentPick;
  readonly children: ReactNode;
}): ReactNode {
  const scope = useTeamViewingHost();
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const kinds = personalPageHeldKinds(props.section);
  // Personal's holds as a team's: a page read from the cloud shows every hold
  // of its configuration, whichever computer proposed it.
  const review = useTeamEnvironmentReviewRead(
    environmentId,
    props.section === "secrets" ||
      (kinds !== null && props.section !== "skills"),
  );
  const entries = environmentReadData(review) ?? [];
  useRereadOnStaleWrite(null, environmentId);
  useRereadConfigurationOnFocus(environmentId);
  return (
    <PersonalPageContext.Provider
      value={{
        section: props.section,
        pick: props.pick,
        state: { kind: "unknown" },
        hostName: scope.viewingHost?.hostLabel ?? "",
        hostId: scope.viewingHost?.hostId ?? null,
        client: scope.client,
        localOverrides: NO_OVERRIDES,
        notices: NO_NOTICES,
        review: entries.flatMap((row) =>
          props.section === "secrets" || kinds?.has(row.entry.kind) === true
            ? [row.entry]
            : [],
        ),
      }}
    >
      {props.children}
    </PersonalPageContext.Provider>
  );
}

function PersonalPageFrameForKinds(props: {
  readonly section: SettingsSectionId;
  readonly kinds: ReadonlySet<string>;
  readonly children: ReactNode;
}): ReactNode {
  const pick = useEnvironmentPick();
  const environment = useWindowHostEnvironmentState(props.kinds, true);
  const { state } = environment;
  // A save on this page that lost to a change made elsewhere re-reads it.
  useRereadOnStaleWrite(environment.hostId, null);
  const readOnly = readOnlyHere(state);
  return (
    <PersonalPageContext.Provider
      value={{ ...environment, section: props.section, pick }}
    >
      {readOnly ? (
        <div className="contents">
          <PersonalPageReadOnlyLine />
          <div inert className="opacity-60">
            {props.children}
          </div>
        </div>
      ) : (
        props.children
      )}
    </PersonalPageContext.Provider>
  );
}

/**
 * The read-only page's note, outside the inert region so it stays readable
 * by assistive technology; the shell skips its own header content in that
 * state.
 */
function PersonalPageReadOnlyLine(): ReactNode {
  const value = useContext(PersonalPageContext);
  if (value === null || !readOnlyHere(value.state)) return null;
  return (
    <div className="mx-auto w-full max-w-5xl px-5 pt-5">
      <PersonalReadOnlyNote state={value.state} />
    </div>
  );
}

/**
 * Read-only on a host whose version predates these settings, and on a team's
 * host, whose settings are the team's.
 */
function readOnlyHere(state: PersonalHostState): boolean {
  return state.kind === "unsupported" || teamNameOf(state) !== null;
}

/** Why a Personal page or part is read-only here: the team line, or the update line. */
function PersonalReadOnlyNote(props: {
  readonly state: PersonalHostState;
}): ReactNode {
  const teamName = teamNameOf(props.state);
  if (teamName !== null) return <TeamOwnedLine teamName={teamName} />;
  return (
    <p
      data-testid="personal-page-read-only"
      role="status"
      className="max-w-[72ch] rounded-md border border-info/30 bg-info/10 px-3 py-1.5 text-ui-sm text-info-foreground"
    >
      {UPDATE_HOST_TEXT}
    </p>
  );
}

/**
 * The part of a Personal page that saves an item kind through the window's
 * host, on a page that is not that kind's (Permissions' Browser tab): locked
 * as the frame locks a page, under the same line.
 */
export function PersonalReadOnlyRegion(props: {
  readonly children: ReactNode;
}): ReactNode {
  const value = useContext(PersonalPageContext);
  if (value === null || !readOnlyHere(value.state)) return props.children;
  return (
    <div className="flex flex-col gap-2">
      <PersonalReadOnlyNote state={value.state} />
      <div inert className="opacity-60">
        {props.children}
      </div>
    </div>
  );
}

/**
 * What a Personal page's header holds under its description, for
 * `SettingsPanelShell`: Secrets' `Details` and the page's notices. Nothing
 * outside a Personal page, and nothing on a read-only one, whose note the
 * frame draws above the inert page instead.
 */
export function PersonalPageHeaderStatus(): ReactNode {
  const value = useContext(PersonalPageContext);
  if (value === null) return null;
  if (value.pick.kind === "team")
    return (
      <>
        <SecretsDetailsRow section={value.section} />
        <PersonalPageNotices />
      </>
    );
  if (readOnlyHere(value.state)) return null;
  return (
    <>
      <SecretsDetailsRow section={value.section} />
      <PersonalPageNotices />
    </>
  );
}

/** On Secrets, the page's own `Details`. */
function SecretsDetailsRow(props: {
  readonly section: SettingsSectionId;
}): ReactNode {
  return props.section === "secrets" ? <SecretsHeaderDetails /> : null;
}
