import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  connectorCatalogueIdForProvider,
  connectorCatalogueName,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorServiceConnection,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import {
  connectorFailureLine,
  connectorShortName,
  type ConnectorFailure,
} from "@traycer/protocol/environment/connector-list";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import {
  connectorApprovalWait,
  subscribeApprovalMessageCopied,
} from "@/components/settings/environment/connector-approval";
import { attemptFailure } from "@/components/settings/environment/connector-list-model";
import {
  connectorKey,
  returnView,
  subscribeReturns,
} from "@/components/settings/environment/connector-return-broker";
import { CONNECT_FAILED } from "@/components/settings/environment/connector-refusal";
import { connectorApprovalLine } from "@/components/settings/environment/use-connector-approval";
import {
  useServicePage,
  type ServicePageEnd,
} from "@/hooks/bot-connectors/use-service-page";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSettingsPresence } from "@/hooks/settings/use-settings-presence";
import { useEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";
import {
  closeSystemOverlay,
  openSettingsSection,
} from "@/lib/settings-navigation";
import {
  existingEpicTabIntent,
  navigateToTabIntent,
} from "@/lib/tab-navigation";
import {
  requestConnectorsPage,
  type ConnectorsPageRequest,
} from "@/stores/settings/connectors-page-store";
import { useHeldEpicSurface } from "@/stores/tabs/held-top-level-surfaces";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

export type ConnectorRow = Pick<
  ConnectorsPageRequest,
  "environmentId" | "catalogueId"
>;

/** Why the service isn't connected, in the window that asked for it. */
export interface ConnectorTripLine {
  readonly text: string;
  /** Somebody else has to act first, which is not an error. */
  readonly waits: boolean;
}

export interface ConnectorTripEnd {
  readonly connected: boolean;
  readonly line: ConnectorTripLine | null;
}

function failed(text: string): ConnectorTripLine {
  return { text, waits: false };
}

/** Whether the person's own role in the service was refused. */
function roleRefused(failure: ConnectorFailure | null): boolean {
  return (
    failure?.code === "sentry_admin_required" ||
    failure?.reason === "service_permission"
  );
}

/** The line of a service that waits for its own admin. Null for any other. */
function approvalLine(
  service: EnvironmentConnectorSummary | undefined,
  catalogueId: string,
  name: string,
): ConnectorTripLine | null {
  const wait = connectorApprovalWait(service);
  // An approval that is given is taken up by connecting.
  if (wait === null || wait.phase === "approved") return null;
  const { tone, line } = connectorApprovalLine(
    wait.phase,
    connectorShortName(catalogueId, name),
    wait.place,
  );
  return { text: line, waits: tone !== "failed" };
}

function environmentName(
  environment: SettingsEnvironment | undefined,
): string | null {
  if (environment === undefined) return null;
  return environment.ownerKind === "user" ? "Personal" : environment.label;
}

const MAY_NOT_CHANGE: ConnectorFailure = {
  code: "environment_action_forbidden",
  reason: null,
  approvalUrl: null,
};

const ROLE_TOO_LOW: ConnectorFailure = {
  code: "sentry_admin_required",
  reason: null,
  approvalUrl: null,
};

/**
 * Connects a service for a bot's window, from the press to its end. The attempt
 * is Settings › Connectors' own, so the service's row there shows it as it goes,
 * and still says why where it failed.
 */
export function ConnectorTrip(props: {
  /** The bot's computer, whose environment gets the service. */
  readonly hostId: string;
  readonly provider: ConnectorProviderId;
  /** An attempt is under way, and `row` shows it. */
  readonly onUnderWay: (row: ConnectorRow) => void;
  /**
   * The person's role was refused, or null once they try again. True where the
   * trip goes on, on the row that has a message to send.
   */
  readonly onRoleRefused: (line: ConnectorTripLine | null) => boolean;
  /** Told once. */
  readonly onEnd: (end: ConnectorTripEnd) => void;
}): null {
  const catalogueId =
    connectorCatalogueIdForProvider(props.provider) ?? props.provider;
  const name = connectorCatalogueName(catalogueId) ?? catalogueId;
  const page = useServicePage(props.hostId, catalogueId, name);
  const { environmentId, service } = page;
  const environments = useEnvironmentListQuery("at-once");
  const environment = environments.data?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const connector = {
    catalogueId,
    name,
    environment: environmentName(environment),
    connectorsUrl: null,
  };
  const known = environment !== undefined && service !== undefined;
  const unknowable =
    page.unreadable ||
    (environment === undefined && environments.isError) ||
    (environmentId !== null &&
      environment === undefined &&
      environments.isSuccess);
  /** Only the service's row was shown: no press of the trip's is under way. */
  const rowOnly = useRef(false);
  const told = useRef(false);
  const end = (connected: boolean, line: ConnectorTripLine | null): void => {
    if (told.current) return;
    told.current = true;
    props.onEnd({ connected, line });
  };
  const [approving, setApproving] = useState(false);
  /** The failed attempt that the row already showed. This one replaces it. */
  const earlier = useRef<number | null>(null);
  const underWay = useRef(false);
  /** What the refused role's row still says, until it is tried again. */
  const refusal = useRef<ConnectorTripLine | null>(null);

  /** Follows the attempt, whose window can also start it again or give it up. */
  const follow = useEffectEvent((row: ConnectorRow): void => {
    const view = returnView(connectorKey(row.environmentId, catalogueId, null));
    if (view === null) {
      // Of a row it only showed, the service itself says how it went.
      if (underWay.current && !rowOnly.current) end(false, refusal.current);
    } else if (view.state.kind !== "failed") {
      if (refusal.current !== null) {
        refusal.current = null;
        props.onRoleRefused(null);
      }
      if (underWay.current) return;
      underWay.current = true;
      props.onUnderWay(row);
    } else if (view.phase !== earlier.current) {
      const failure = attemptFailure(view, connector);
      const line = { text: failure.line, waits: failure.waitsForSomeone };
      if (roleRefused(view.failure) && props.onRoleRefused(line)) {
        earlier.current = view.phase;
        refusal.current = line;
      } else end(false, line);
    }
  });
  /**
   * What the press does: opens the service's page, only shows its row, where a
   * new link for its admin is made, or nothing, and the trip has ended.
   */
  const begin = useEffectEvent((): "open" | "row" | "ended" => {
    if (!known) {
      end(false, failed(CONNECT_FAILED));
      return "ended";
    }
    if (!mayChangeConfiguration(configurationRoleOf(environment))) {
      end(false, failed(connectorFailureLine(MAY_NOT_CHANGE, connector).line));
      return "ended";
    }
    if (connectorApprovalWait(service)?.phase === "link-ended") return "row";
    const waiting = approvalLine(service, catalogueId, name);
    if (waiting !== null) end(false, waiting);
    return waiting === null ? "open" : "ended";
  });
  // The page keeps the `onEnd` of the press, and the window has changed since.
  const settle = useEffectEvent((how: ServicePageEnd): void => {
    if (how === "connected") end(true, null);
    else if (how === "cancelled") end(false, null);
    else if (how === "failed") end(false, failed(CONNECT_FAILED));
    else if (how === "awaiting_approval") setApproving(true);
  });
  const open = useEffectEvent((): void => {
    earlier.current =
      page.attempt?.state.kind === "failed" ? page.attempt.phase : null;
    page.open({
      ask: (row) => ({
        reconnect: connectorServiceConnection(row) === "connected",
      }),
      onEnd: (how) => settle(how),
    });
  });
  const showRow = useEffectEvent((id: string): void => {
    rowOnly.current = true;
    earlier.current =
      page.attempt?.state.kind === "failed" ? page.attempt.phase : null;
    props.onUnderWay({ environmentId: id, catalogueId });
  });
  // While the list is read again, the failure is the last read's.
  const ready = known || (unknowable && !environments.isFetching);
  const opened = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (!opened.current) {
      opened.current = true;
      const does = begin();
      if (does === "ended") return;
      if (does === "open") open();
      else if (environmentId !== null) showRow(environmentId);
    }
    if (environmentId === null) return;
    const row = { environmentId, catalogueId };
    let following = true;
    follow(row);
    // An attempt leaves the list just before it says how it ended.
    const stop = subscribeReturns(() =>
      queueMicrotask(() => {
        if (following) follow(row);
      }),
    );
    return () => {
      following = false;
      stop();
    };
  }, [ready, environmentId, catalogueId]);

  // The admin's new link is on the clipboard: the rest is the admin's.
  const copied = useEffectEvent((id: string, service: string): void => {
    if (!rowOnly.current || id !== environmentId || service !== catalogueId)
      return;
    const { line } = connectorApprovalLine(
      "requested",
      connectorShortName(catalogueId, name),
      connectorApprovalWait(page.service)?.place ?? null,
    );
    end(false, { text: line, waits: true });
  });
  useEffect(
    () => subscribeApprovalMessageCopied((id, of) => copied(id, of)),
    [],
  );
  const connected =
    service !== undefined &&
    connectorServiceConnection(service) === "connected" &&
    connectorApprovalWait(service) === null;
  const endConnected = useEffectEvent((): void => {
    if (rowOnly.current) end(true, null);
  });
  useEffect(() => {
    if (connected) endConnected();
  }, [connected]);

  // The service's row was read again before the attempt ended, so this says who
  // has to approve it. An approval that is given still takes a higher role.
  const endApproving = useEffectEvent(() =>
    end(
      false,
      connectorApprovalWait(service)?.phase === "approved"
        ? failed(connectorFailureLine(ROLE_TOO_LOW, connector).line)
        : approvalLine(service, catalogueId, name),
    ),
  );
  useEffect(() => {
    if (approving) endApproving();
  }, [approving]);
  return null;
}

/**
 * Whether the person is still on the Settings visit that was opened for them,
 * with nothing typed or open there but in the row of `catalogueId`, whose own
 * field takes the browser's code. Once they have left it or done either, it
 * stays that way.
 */
function useVisitStayedPut(
  catalogueId: string,
  arrived: boolean,
  inSettings: boolean,
): () => boolean {
  // The modal keeps its section in one store, the tab and the phone's page in
  // their path. A change to either is a move.
  const modalSection = useSettingsSectionStore((state) => state.section);
  const tabPath = useTabsStore((state) => state.systemTabs.settings?.lastPath);
  const section = `${modalSection} ${tabPath ?? ""}`;
  const moved = useRef(false);
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (!arrived) return;
    first.current ??= section;
    if (!inSettings || section !== first.current) moved.current = true;
  }, [arrived, inSettings, section]);
  useEffect(() => {
    if (!arrived) return;
    const typed = ({ target }: Event): void => {
      const row =
        target instanceof Element ? target.closest("[data-connector]") : null;
      if (row?.getAttribute("data-connector") !== catalogueId)
        moved.current = true;
    };
    document.addEventListener("input", typed, true);
    return () => document.removeEventListener("input", typed, true);
  }, [arrived, catalogueId]);
  return () => {
    // The modal is itself a dialog; anything more is open over the page.
    const own =
      getSystemTabModalApi()?.isOverlayActive("settings") === true ? 1 : 0;
    // A parked one, as the phone's side menu is all along, is inert.
    const open = [
      ...document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
    ].filter((dialog) => dialog.closest("[inert]") === null).length;
    return !moved.current && open <= own;
  };
}

/**
 * Shows a connector's row in Settings while the bot's window, opened from its
 * task, is aside, and says when the person is back at the task. Once the trip
 * has `ended` it takes them there, unless they have gone somewhere else.
 */
export function SettingsOverTask(props: {
  readonly row: ConnectorRow;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly ended: boolean;
  readonly onBack: () => void;
}): null {
  const { row, epicId, viewTabId, ended } = props;
  const navigate = useNavigate();
  const taskShown = usePaneVisible();
  const inSettings = useSettingsPresence() === "shown";
  const [arrived, setArrived] = useState(false);
  const stayed = useVisitStayedPut(row.catalogueId, arrived, inSettings);
  // What the person typed is only in the task's own page.
  useEpicDraftGuard(epicId, true);
  useHeldEpicSurface(viewTabId);

  const asked = useRef(false);
  const show = useEffectEvent((): void => {
    requestConnectorsPage(row);
    if (!openSettingsSection("mcp-servers", () => setArrived(true)))
      setArrived(true);
  });
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    show();
  }, []);

  const leave = useEffectEvent((): void => {
    // Only the visit this trip opened, still as it was opened, is its to end.
    if (!stayed()) return;
    if (getSystemTabModalApi()?.isOverlayActive("settings") === true) {
      closeSystemOverlay();
      return;
    }
    navigateToTabIntent(
      navigate,
      existingEpicTabIntent({ epicId, tabId: viewTabId, focus: undefined }),
      { replace: true },
    );
  });
  const leaving = arrived && ended && inSettings;
  useEffect(() => {
    if (leaving) leave();
  }, [leaving]);

  const back = arrived && taskShown && !inSettings;
  const onBack = useEffectEvent(() => props.onBack());
  useEffect(() => {
    if (back) onBack();
  }, [back]);
  return null;
}
