import type {
  UserSettingsChange,
  UserSettingsResponse,
} from "@traycer/protocol/host/user-settings/contracts";
import type { AccountSettingsCloud } from "@/lib/account-settings/account-settings-sync";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useAccountSettingsSyncStore } from "@/stores/settings/account-settings-sync-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * One account's row, changed by the server's rules: the last merge to arrive
 * wins setting by setting, `onlyIfEmpty` only fills, and a merge that changes
 * nothing writes nothing.
 */
export class StandInCloud implements AccountSettingsCloud {
  settings: UserSettingsResponse["settings"] = {};
  revision: number | null = null;
  offline = false;
  readonly reads: number[] = [];
  readonly merges: UserSettingsChange[][] = [];
  /** While set, an answer is composed at once and delivered when it resolves. */
  held: Promise<void> | null = null;

  seed(settings: UserSettingsResponse["settings"]): void {
    this.settings = settings;
    this.revision = (this.revision ?? 0) + 1;
  }

  /** Holds the answers from here on; call the result to let them arrive. */
  hold(): () => void {
    const gate = Promise.withResolvers<undefined>();
    this.held = gate.promise;
    return () => {
      this.held = null;
      gate.resolve(undefined);
    };
  }

  private async answer(): Promise<UserSettingsResponse> {
    const answer = structuredClone({
      settings: this.settings,
      revision: this.revision,
    });
    await this.held;
    return answer;
  }

  readonly read = (): Promise<UserSettingsResponse> => {
    this.reads.push(Date.now());
    if (this.offline) return Promise.reject(new Error("offline"));
    return this.answer();
  };

  readonly merge = (
    changes: UserSettingsChange[],
  ): Promise<UserSettingsResponse> => {
    this.merges.push(changes);
    if (this.offline) return Promise.reject(new Error("offline"));
    const next = { ...this.settings };
    for (const { name, value, onlyIfEmpty } of changes) {
      if (!onlyIfEmpty || !Object.hasOwn(next, name)) next[name] = value;
    }
    if (JSON.stringify(next) !== JSON.stringify(this.settings)) this.seed(next);
    return this.answer();
  };
}

/** A device that has chosen nothing and never met an account. */
export function resetDevice(): void {
  window.localStorage.clear();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useOnboardingStore.setState(useOnboardingStore.getInitialState(), true);
  useAccountSettingsSyncStore.setState(
    useAccountSettingsSyncStore.getInitialState(),
    true,
  );
  useKeybindingStore.setState(useKeybindingStore.getInitialState(), true);
  useAccountLastPickStore.setState({ pick: null });
  useThemeLibraryStore.setState({
    themes: [],
    selected: { light: null, dark: null },
    draft: null,
    error: null,
  });
}
