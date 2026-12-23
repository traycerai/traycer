import { beforeEach, describe, expect, it } from "vitest";
import { composerRunSettingsKey } from "@/lib/persist";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";

const NAME = composerRunSettingsKey(null);

describe("migrateOnRead without the desktop bridge", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("lets zustand write the migrated record back, as the web always has", async () => {
    window.localStorage.setItem(
      NAME,
      JSON.stringify({
        state: { globalLastRunSettings: null, epicRunSettingsByEpicId: {} },
        version: 1,
      }),
    );
    useComposerRunSettingsStore.persist.setOptions({ name: NAME });

    await useComposerRunSettingsStore.persist.rehydrate();

    const stored: unknown = JSON.parse(
      window.localStorage.getItem(NAME) ?? "null",
    );
    expect(stored).toMatchObject({ version: 2 });
  });
});
