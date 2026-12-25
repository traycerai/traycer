import { useEffect, useRef } from "react";
import { focusManager } from "@tanstack/react-query";
import { AppState } from "react-native";
import { samePick } from "./same-pick";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettings } from "../../frame";

/** Keeps the environment the pages show and the reference's own pick as one. */
export function PickSync() {
  const { environments } = useSettings();
  const { pick, list, select } = environments;
  const synced = useRef(false);
  useEffect(() => {
    const store = useSettingsEnvironmentPickStore.getState();
    if (!samePick(store.pick, pick)) {
      // The first is no act of the person's, which would cancel a link that
      // named a computer before this started.
      if (synced.current) store.setPick(pick);
      else store.setPickUnprompted(pick);
    }
    synced.current = true;
  }, [pick]);
  useEffect(
    () =>
      useSettingsEnvironmentPickStore.subscribe((next, previous) => {
        if (next.pick === null || samePick(next.pick, previous.pick)) return;
        const { pick: wanted } = next;
        const row = list.find((entry) =>
          wanted.kind === "team"
            ? entry.id === wanted.environmentId
            : entry.kind === wanted.kind,
        );
        if (row !== undefined) select(row.id);
      }),
    [list, select],
  );
  return null;
}

/** Reads refresh when the app comes to the front and stop behind it. */
export function useAppFocus() {
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      focusManager.setFocused(state === "active");
      if (state === "active") window.dispatchEvent(new Event("focus"));
    });
    return () => {
      sub.remove();
      focusManager.setFocused(undefined);
    };
  }, []);
}
