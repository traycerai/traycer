import {
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import {
  browserTabId,
  subscribeBrowserTabId,
} from "@/lib/browser-tab-identity";
import { useDesktopWindowId } from "@/lib/windows/desktop-window-id";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/** The computer the window showed inside a configuration (`environmentPickValue`). */
interface SavedHost {
  readonly environment: string;
  readonly hostId: string;
  readonly name: string;
}

/** What one window saves for one account. */
interface SavedRecord {
  readonly pick: EnvironmentPick | null;
  readonly host: SavedHost | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function field(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function savedPick(pick: unknown): EnvironmentPick | null {
  if (typeof pick !== "object" || pick === null) return null;
  const kind = field(pick, "kind");
  if (kind === "personal") return PERSONAL_PICK;
  if (kind === "team") {
    const environmentId = text(field(pick, "environmentId"));
    return environmentId === null ? null : { kind: "team", environmentId };
  }
  if (kind !== "local") return null;
  const hostId = text(field(pick, "hostId"));
  const hostName = field(pick, "hostName");
  return hostId === null || typeof hostName !== "string"
    ? null
    : { kind: "local", hostId, hostName };
}

function savedHost(host: unknown): SavedHost | null {
  if (typeof host !== "object" || host === null) return null;
  const environment = text(field(host, "environment"));
  const hostId = text(field(host, "hostId"));
  const name = field(host, "name");
  return environment === null || hostId === null || typeof name !== "string"
    ? null
    : { environment, hostId, name };
}

function readRecord(name: string): SavedRecord | null {
  try {
    const raw = window.localStorage.getItem(name);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const state = field(parsed, "state");
    if (typeof state !== "object" || state === null) return null;
    return {
      pick: savedPick(field(state, "pick")),
      host: savedHost(field(state, "host")),
    };
  } catch {
    return null;
  }
}

function writeRecord(name: string, record: SavedRecord): void {
  try {
    window.localStorage.setItem(
      name,
      JSON.stringify({ state: record, version: 1 }),
    );
  } catch {
    // Storage refused: the window keeps its pick until it closes.
  }
}

function removeRecord(name: string): void {
  try {
    window.localStorage.removeItem(name);
  } catch {
    // Storage refused: nothing was saved to forget.
  }
}

/** The computer the window shows inside its configuration now, if one is chosen. */
function shownHost(): SavedHost | null {
  const { pick, defaultPick } = useSettingsEnvironmentPickStore.getState();
  const environment = environmentPickValue(pick ?? defaultPick);
  if (environment === "") return null;
  const host =
    useSettingsHostScopeStore.getState().hostByEnvironment[environment];
  return host === undefined
    ? null
    : { environment, hostId: host.hostId, name: host.name };
}

/** A restored computer waiting on the host lists, and the act that restored it. */
interface PendingHost {
  readonly host: SavedHost;
  readonly act: number;
}

/**
 * Saves, per window and per account, the configuration Settings ▸
 * Environment shows and the computer chosen inside it, and restores both
 * after a reload. A restored pick is the window's newest act, so no write
 * that waited from before it lands over it, and any act after it (a pick,
 * a named entry) keeps the restored computer from applying. The computer
 * waits for the account's host lists: one they list (offline or not) is
 * shown again, one they answer without is dropped and the configuration
 * opens with no computer chosen, as it does with none saved. A switch of
 * account reads that account's record, or none, and sign-out forgets it, so
 * a pick is never applied under another account. A browser tab that takes
 * a new id carries its record to it.
 */
export function SettingsEnvironmentPickPersistLifecycleBridge(): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const desktopWindowId = useDesktopWindowId();
  const readWindowId = useCallback(
    () => desktopWindowId ?? browserTabId(),
    [desktopWindowId],
  );
  const windowId = useSyncExternalStore(subscribeBrowserTabId, readWindowId);
  const account = useRef<{ readonly userId: string | null } | null>(null);
  const recordName = useRef<string | null>(null);
  const pendingHost = useRef<PendingHost | null>(null);
  const options = useHostOptions();

  const save = useCallback(() => {
    const name = recordName.current;
    if (name === null) return;
    const pending = pendingHost.current;
    if (
      pending !== null &&
      pending.act !== useSettingsEnvironmentPickStore.getState().acts
    ) {
      pendingHost.current = null;
    }
    writeRecord(name, {
      pick: useSettingsEnvironmentPickStore.getState().pick,
      host: pendingHost.current?.host ?? shownHost(),
    });
  }, []);

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      pendingHost.current = null;
      if (transition.kind === "signedOut") {
        if (recordName.current !== null) removeRecord(recordName.current);
        account.current = null;
        recordName.current = null;
        useSettingsEnvironmentPickStore.setState((state) => ({
          pick: null,
          acts: state.acts + 1,
        }));
        return;
      }
      const name = settingsEnvironmentPickKey(transition.userId, windowId);
      account.current = { userId: transition.userId };
      recordName.current = name;
      const record = readRecord(name);
      const act = useSettingsEnvironmentPickStore.getState().acts + 1;
      pendingHost.current =
        record?.host === null || record?.host === undefined
          ? null
          : { host: record.host, act };
      useSettingsEnvironmentPickStore.setState({
        pick: record?.pick ?? null,
        acts: act,
      });
    },
    [windowId],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  // A tab that took a new id keeps its record under that id.
  useEffect(() => {
    const signedIn = account.current;
    if (signedIn === null) return;
    const name = settingsEnvironmentPickKey(signedIn.userId, windowId);
    if (name === recordName.current) return;
    recordName.current = name;
    save();
  }, [windowId, save]);

  useEffect(() => {
    const unsubscribePick = useSettingsEnvironmentPickStore.subscribe(save);
    const unsubscribeHost = useSettingsHostScopeStore.subscribe(save);
    return () => {
      unsubscribePick();
      unsubscribeHost();
    };
  }, [save]);

  const { hosts, listsResolved, listsFailed } = options;
  useEffect(() => {
    const pending = pendingHost.current;
    if (pending === null) return;
    if (pending.act !== useSettingsEnvironmentPickStore.getState().acts) {
      pendingHost.current = null;
      return;
    }
    if (!listsResolved || listsFailed) return;
    pendingHost.current = null;
    const { host } = pending;
    if (hosts.some((option) => option.hostId === host.hostId)) {
      useSettingsHostScopeStore.setState((state) =>
        state.hostByEnvironment[host.environment] !== undefined
          ? state
          : {
              hostByEnvironment: {
                ...state.hostByEnvironment,
                [host.environment]: { hostId: host.hostId, name: host.name },
              },
            },
      );
    }
    save();
  }, [hosts, listsResolved, listsFailed, save]);

  return null;
}
