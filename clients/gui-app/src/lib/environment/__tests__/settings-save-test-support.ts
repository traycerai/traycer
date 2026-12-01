import { useSettingsSaveMemoryStore } from "@/stores/settings/settings-save-memory-store";

export function recordsGone(): Promise<void> {
  const empty = (): boolean =>
    Object.keys(useSettingsSaveMemoryStore.getState().records).length === 0;
  if (empty()) return Promise.resolve();
  const done = Promise.withResolvers<void>();
  const unsubscribe = useSettingsSaveMemoryStore.subscribe(() => {
    if (!empty()) return;
    unsubscribe();
    done.resolve();
  });
  return done.promise;
}
