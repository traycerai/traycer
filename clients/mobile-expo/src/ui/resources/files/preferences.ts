import { useSettingsStore } from "@/stores/settings/settings-store";

/** The range Settings allows. */
export const SMALLEST_CODE = 10;
export const LARGEST_CODE = 24;

export function setCodeSize(wanted: number) {
  useSettingsStore.getState().setCodeFontSize(wanted);
}
/** Text size of code, in files, in diffs and in Settings. */
export function useCodeSize() {
  return useSettingsStore((state) => state.codeFontSize);
}

/** Off only once the person turns it off: a phone has no room for long lines. */
export function useFileWrap() {
  const wrap = useSettingsStore((state) => state.workspaceFileWordWrap) ?? true;
  const set = useSettingsStore((state) => state.setWorkspaceFileWordWrap);
  return [wrap, set] as const;
}

export function useDiffPreferences() {
  const value = useSettingsStore((state) => state.diffViewerPreferences);
  const patch = useSettingsStore((state) => state.patchDiffViewerPreferences);
  return [value, patch] as const;
}
