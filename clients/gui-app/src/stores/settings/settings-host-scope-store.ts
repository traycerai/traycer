import { create } from "zustand";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  environmentPickValue,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";

// A named link selects pendingHostId immediately. Placement supplies only
// the environment key. Every section must wait on the same selection.
export const PLACING_HOST = "placing";
export const SHOWN_HOST = "shown";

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
  readonly editHost: (key: string, host: SettingsHostSelection) => void;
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
  readonly requestEditor: (hostId: string | null) => void;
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
    const { pendingHostId, pendingAct, abandonHostEntry } =
      useSettingsHostScopeStore.getState();
    if (pendingHostId !== null && picks.acts !== pendingAct) {
      abandonHostEntry(pendingHostId);
    }
  });
}

export const useSettingsHostScopeStore = create<SettingsHostScopeState>(
  (set, get) => ({
    editing: null,
    editEnvironment: () => set({ editing: null, pendingHostId: null }),
    editHost: (key, host) =>
      set((state) => ({
        editing: key,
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
        };
      }),
    forget: (key, id) =>
      set((state) => {
        if (state.hostByEnvironment[key]?.hostId !== id) return state;
        const hostByEnvironment = { ...state.hostByEnvironment };
        delete hostByEnvironment[key];
        return {
          hostByEnvironment,
          editing: state.editing === key ? null : state.editing,
        };
      }),
    requestEditor: (id) => {
      if (id !== null) {
        beginPlacement(id, true);
        return;
      }
      const picks = useSettingsEnvironmentPickStore.getState();
      const pick = picks.pick ?? picks.defaultPick;
      const key = environmentPickValue(pick);
      const shown = get().hostByEnvironment[key];
      if (pick.kind === "local")
        get().editHost(key, { hostId: pick.hostId, name: pick.hostName });
      else if (shown !== undefined) get().editHost(key, shown);
      else set({ editing: SHOWN_HOST, pendingHostId: null });
    },
    requestHost: (id) => beginPlacement(id, get().editing !== null),
    completeHostEntry: (host, pick) =>
      set((state) =>
        state.pendingHostId !== host.hostId
          ? state
          : {
              editing:
                state.editing === null ? null : environmentPickValue(pick),
              hostByEnvironment: {
                ...state.hostByEnvironment,
                [environmentPickValue(pick)]: host,
              },
              pendingHostId: null,
            },
      ),
    abandonHostEntry: (hostId) =>
      set((state) =>
        state.pendingHostId === hostId ? { pendingHostId: null } : state,
      ),
    reset: () =>
      set({ editing: null, hostByEnvironment: {}, pendingHostId: null }),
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

function beginPlacement(hostId: string, edit: boolean): void {
  retireSupersededEntries();
  const pendingAct = useSettingsEnvironmentPickStore.getState().startFollow();
  useSettingsHostScopeStore.setState({
    pendingHostId: hostId,
    pendingAct,
    editing: edit ? PLACING_HOST : null,
  });
}
