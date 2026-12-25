import { use, useEffect, useRef, useState } from "react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  closeBotSettings,
  setBotSettingsAside,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { BotWindowPlaceContext } from "@/components/task-bots/bot-window-place";
import type {
  ConnectorRow,
  ConnectorTripEnd,
  ConnectorTripLine,
} from "@/components/task-bots/connector-trip";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { requestConnectorsPage } from "@/stores/settings/connectors-page-store";

/**
 * The services that connect with one press, while the bot's window steps aside
 * for Settings › Connectors. The others open their Connect view over the window.
 */
const CONNECTS_IN_SETTINGS: ReadonlySet<ConnectorProviderId> = new Set([
  "sentry",
]);

interface Trip {
  readonly provider: ConnectorProviderId;
  readonly onConnected: () => void;
  readonly ended: boolean;
  readonly staysOnRow: boolean;
}

export interface ConnectorTripControl {
  readonly provider: ConnectorProviderId | null;
  /** A service is being connected, or the window isn't back yet. */
  readonly on: boolean;
  readonly ended: boolean;
  /** It ended, and not on a row with a message to send, where people stay. */
  readonly over: boolean;
  /** The window is off the screen, with all it holds. */
  readonly aside: boolean;
  /** The row Settings shows over the bot's task. Null in any other place. */
  readonly rowOverTask: ConnectorRow | null;
  /** Why the last service isn't connected. */
  readonly line: ConnectorTripLine | null;
  /** Whether `provider` connects this way. A press during another does nothing. */
  readonly start: (
    provider: ConnectorProviderId,
    onConnected: () => void,
  ) => boolean;
  readonly underWay: (row: ConnectorRow) => void;
  readonly end: (end: ConnectorTripEnd) => void;
  /** Brings the window back, and leaves what is under way to Settings. */
  readonly comeBack: () => void;
}

/** Connecting a service from the bot's window that `opening` names. */
export function useConnectorTrip(opening: number): ConnectorTripControl {
  const place = use(BotWindowPlaceContext);
  const [trip, setTrip] = useState<Trip | null>(null);
  const [line, setLine] = useState<ConnectorTripLine | null>(null);
  const [rowOverTask, setRowOverTask] = useState<ConnectorRow | null>(null);
  const aside = useBotSettingsDialogStore(
    ({ target }) => target?.opening === opening && target.aside === true,
  );
  const comeBack = (): void => {
    setTrip(null);
    setRowOverTask(null);
    setBotSettingsAside(opening, false);
  };
  // A task's second tab draws this window too, and has no trip to take with it.
  useClosedWhileAside(opening, trip !== null);
  return {
    provider: trip?.provider ?? null,
    on: trip !== null,
    ended: trip?.ended === true,
    over: trip?.ended === true && !trip.staysOnRow,
    aside,
    rowOverTask,
    line,
    start: (provider, onConnected) => {
      if (trip !== null) return true;
      // The line is the last press's, so the next one ends it.
      setLine(null);
      if (!CONNECTS_IN_SETTINGS.has(provider)) return false;
      setTrip({ provider, onConnected, ended: false, staysOnRow: false });
      return true;
    },
    underWay: (row) => {
      if (place.over === "task") setRowOverTask(row);
      else {
        requestConnectorsPage(row);
        // Closed since, with this window kept open over what it leaves.
        if (place.closed) navigateToSettingsSection("mcp-servers");
      }
      setBotSettingsAside(opening, true);
    },
    end: (end) => {
      setLine(end.line);
      if (end.connected) trip?.onConnected();
      // Over its task, the window waits for the person to be back there.
      if (rowOverTask === null) comeBack();
      else {
        const { staysOnRow } = end;
        setTrip(
          (current) => current && { ...current, ended: true, staysOnRow },
        );
      }
    },
    comeBack,
  };
}

/** A window that goes while it is aside, as with its task's tab, is closed. */
function useClosedWhileAside(opening: number, started: boolean): void {
  const here = useRef(false);
  const mine = useRef(started);
  useEffect(() => {
    mine.current = started;
  }, [started]);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      // Strict Mode's replay is here again before this runs.
      queueMicrotask(() => {
        const { target } = useBotSettingsDialogStore.getState();
        if (
          !here.current &&
          mine.current &&
          target?.opening === opening &&
          target.aside === true
        )
          closeBotSettings();
      });
    };
  }, [opening]);
}
