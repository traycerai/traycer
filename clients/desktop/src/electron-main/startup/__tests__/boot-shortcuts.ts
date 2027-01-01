import {
  GLOBAL_SHORTCUT_DEFAULT_CHORDS,
  type GlobalShortcutsSnapshot,
} from "../../../ipc-contracts/global-shortcuts-types";

export const getRegisteredAccelerator = () => null;
export const initGlobalShortcutsRegistry = () => undefined;
export const onGlobalShortcutsChange = () => () => undefined;

export function reconcileGlobalShortcuts(): Promise<GlobalShortcutsSnapshot> {
  return Promise.resolve<GlobalShortcutsSnapshot>({
    sequence: 0,
    statuses: {
      summon: {
        id: "summon",
        intent: { enabled: true, chord: null },
        effectiveChord: GLOBAL_SHORTCUT_DEFAULT_CHORDS.summon,
        status: "disabled",
      },
    },
  });
}
