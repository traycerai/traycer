import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ScopedProviderLocation } from "./settings-scope-store";
import { create } from "zustand";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  environmentPickValue,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";

// A named link selects pendingHostId immediately. Placement supplies only
// the environment key. Every section must wait on the same selection.
export const PLACING_HOST = "placing";

export interface ProviderDestination {
  readonly harnessId: GuiHarnessId;
  readonly tab?: string;
  readonly profileId?: string | null;
  readonly startSignIn?: boolean;
  readonly field?: ScopedProviderLocation;
}

export interface ProviderRequest extends ProviderDestination {
  readonly hostId: string | null;
}

export interface SettingsHostSelection {
  readonly hostId: string;
  readonly name: string;
}

/** Settings view selections belong to this window and account; the pick bridge restores the shown one after a reload. */
interface SettingsHostScopeState {
  /** Null edits shared settings. Otherwise the editor follows this exact Overview selection,
   * even when upkeep has to switch the visible configuration. */
  readonly editing: string | null;
  readonly editEnvironment: () => void;
  readonly editHost: (
    key: string,
    host: SettingsHostSelection & {
      readonly destination?: ProviderDestination;
    },
  ) => void;
  readonly hostByEnvironment: Readonly<
    Record<string, SettingsHostSelection | undefined>
  >;
  /** A named entry waits for its environment before any host panel can read. */
  readonly pendingHostId: string | null;
  /** The pick store's act that requested `pendingHostId` (`startFollow`). */
  readonly pendingAct: number;
  readonly selectHost: (
    pick: EnvironmentPick,
    host: SettingsHostSelection | null,
  ) => void;
  readonly providerRequest: ProviderRequest | null;
  readonly requestEditor: (
    hostId: string | null,
    destination: ProviderDestination | null,
  ) => void;
  readonly forget: (key: string, hostId: string) => void;
  readonly requestHost: (hostId: string) => void;
  readonly completeHostEntry: (
    host: SettingsHostSelection,
    pick: EnvironmentPick,
  ) => void;
  readonly abandonHostEntry: (hostId: string) => void;
  readonly reset: () => void;
  readonly adoptHostId: (previous: string, next: string) => void;
}

let retiresSupersededEntries = false;

/**
 * A named entry is the act that requested it: any later act (a pick, another
 * entry, an account change) retires it at once, whether or not its answer
 * ever comes, so a hung read never holds the page. Installed with the first
 * entry.
 */
function retireSupersededEntries(): void {
  if (retiresSupersededEntries) return;
  retiresSupersededEntries = true;
  useSettingsEnvironmentPickStore.subscribe((picks) => {
    const { pendingHostId, pendingAct, providerRequest } =
      useSettingsHostScopeStore.getState();
    if (
      (pendingHostId !== null || providerRequest !== null) &&
      picks.acts !== pendingAct
    ) {
      useSettingsHostScopeStore.setState({
        pendingHostId: null,
        providerRequest: null,
      });
    }
  });
}

export const useSettingsHostScopeStore = create<SettingsHostScopeState>(
  (set, get) => ({
    editing: null,
    providerRequest: null,
    editEnvironment: () =>
      set({ editing: null, pendingHostId: null, providerRequest: null }),
    editHost: (key, { destination, ...host }) =>
      set((state) => ({
        editing: key,
        providerRequest: destination
          ? { ...destination, hostId: host.hostId }
          : null,
        pendingAct: useSettingsEnvironmentPickStore.getState().acts,
        hostByEnvironment: { ...state.hostByEnvironment, [key]: host },
        pendingHostId: null,
      })),
    hostByEnvironment: {},
    pendingHostId: null,
    pendingAct: 0,
    selectHost: (pick, host) =>
      set((state) => {
        const hostByEnvironment = { ...state.hostByEnvironment };
        const key = environmentPickValue(pick);
        if (host === null && state.editing === key) return state;
        if (host === null) delete hostByEnvironment[key];
        else hostByEnvironment[key] = host;
        return {
          hostByEnvironment,
          editing:
            state.editing !== null && host !== null ? key : state.editing,
          pendingHostId: null,
          providerRequest: null,
        };
      }),
    forget: (key, id) =>
      set((state) => {
        if (state.pendingHostId === id)
          return { editing: null, pendingHostId: null, providerRequest: null };
        if (state.hostByEnvironment[key]?.hostId !== id) return state;
        const hostByEnvironment = { ...state.hostByEnvironment };
        delete hostByEnvironment[key];
        return {
          hostByEnvironment,
          editing: state.editing === key ? null : state.editing,
          providerRequest: null,
        };
      }),
    requestEditor: (hostId, destination) => {
      retireSupersededEntries();
      const providerRequest = destination && { ...destination, hostId };
      if (hostId === null) {
        set({
          editing: null,
          pendingHostId: null,
          providerRequest,
          pendingAct: useSettingsEnvironmentPickStore.getState().acts,
        });
        return;
      }
      const { pick } = useSettingsEnvironmentPickStore.getState();
      if (
        pick?.kind === "local" &&
        pick.hostId === hostId &&
        get().pendingHostId === null &&
        destination !== null
      ) {
        get().editHost(environmentPickValue(pick), {
          hostId,
          name: pick.hostName,
          destination,
        });
        return;
      }
      beginPlacement(hostId, true, providerRequest);
    },
    requestHost: (id) => beginPlacement(id, get().editing !== null, null),
    completeHostEntry: (host, pick) =>
      set((state) =>
        state.pendingHostId !== host.hostId
          ? state
          : {
              editing:
                state.editing === null ||
                Boolean(state.providerRequest?.profileId) ||
                state.providerRequest?.tab === "account" ||
                state.providerRequest?.tab === "usage"
                  ? null
                  : environmentPickValue(pick),
              hostByEnvironment: {
                ...state.hostByEnvironment,
                [environmentPickValue(pick)]: host,
              },
              pendingHostId: null,
            },
      ),
    abandonHostEntry: (hostId) =>
      set((state) =>
        state.pendingHostId === hostId
          ? { pendingHostId: null, providerRequest: null }
          : state,
      ),
    reset: () =>
      set({
        editing: null,
        hostByEnvironment: {},
        pendingHostId: null,
        providerRequest: null,
      }),
    adoptHostId: (previous, next) => {
      set((state) => ({
        editing:
          state.editing === `local:${previous}`
            ? `local:${next}`
            : state.editing,
        hostByEnvironment: Object.fromEntries(
          Object.entries(state.hostByEnvironment).map(([key, host]) => [
            key === `local:${previous}` ? `local:${next}` : key,
            host?.hostId === previous ? { ...host, hostId: next } : host,
          ]),
        ),
        providerRequest:
          state.providerRequest?.hostId === previous
            ? { ...state.providerRequest, hostId: next }
            : state.providerRequest,
        pendingHostId:
          state.pendingHostId === previous ? next : state.pendingHostId,
      }));
      const environment = useSettingsEnvironmentPickStore.getState();
      if (
        environment.pick?.kind === "local" &&
        environment.pick.hostId === previous
      ) {
        environment.setPickUnprompted({ ...environment.pick, hostId: next });
      }
      if (
        environment.defaultPick.kind === "local" &&
        environment.defaultPick.hostId === previous
      ) {
        environment.setDefaultPick(
          {
            ...environment.defaultPick,
            hostId: next,
          },
          environment.defaultHostId === previous
            ? next
            : environment.defaultHostId,
        );
      }
    },
  }),
);

function beginPlacement(
  hostId: string,
  edit: boolean,
  providerRequest: ProviderRequest | null,
): void {
  retireSupersededEntries();
  const pendingAct = useSettingsEnvironmentPickStore.getState().startFollow();
  useSettingsHostScopeStore.setState({
    providerRequest,
    pendingHostId: hostId,
    pendingAct,
    editing: edit ? PLACING_HOST : null,
  });
}
