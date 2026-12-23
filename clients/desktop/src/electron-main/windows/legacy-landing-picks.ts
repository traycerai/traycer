import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type { PreferenceFieldEdit } from "@traycer-clients/shared/preference-field-edits";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import type { DesktopStateService } from "../desktop-state/desktop-state-service";
import type { PerWindowState } from "./per-window-state";

type LegacyLandingWindows = Pick<
  PerWindowState,
  | "prepareLegacyLandingSnapshots"
  | "savedLandingSnapshots"
  | "legacyLandingAccount"
  | "claimLegacyLandingAccount"
  | "clearLegacyLandingSources"
  | "retiredLandingPickKeys"
>;

export type LandingPreferenceWindows = LegacyLandingWindows &
  Pick<
    PerWindowState,
    | "onDurableLandingLineage"
    | "onDurableLandingClaim"
    | "retiredLandingPickKeysForOwner"
    | "requiresLandingAdmission"
    | "clearLandingDrafts"
    | "clearPressedWindow"
    | "bindLandingAccount"
  >;

const RETRY_DELAY_MS = 250;

interface BoundLegacyLandingAccount {
  readonly accountId: string;
  readonly admitted: () => boolean;
}

function legacySources(
  windows: LegacyLandingWindows,
): ReadonlyMap<string, readonly PerWindowLandingDraft[]> {
  const sources = new Map<string, readonly PerWindowLandingDraft[]>();
  for (const [windowId, snapshot] of windows.savedLandingSnapshots()) {
    const old = snapshot.landingDrafts.filter((row) => row.settings !== null);
    if (old.length > 0) sources.set(windowId, old);
  }
  return sources;
}

function importFields(
  sources: ReadonlyMap<string, readonly PerWindowLandingDraft[]>,
): readonly PreferenceFieldEdit[] {
  const entries = [...sources.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const ordered = entries
    .flatMap(([, rows]) => rows)
    .sort((a, b) => b.lastTouchedAt - a.lastTouchedAt);
  const selected = new Map<string, PreferenceFieldEdit>();
  for (const row of ordered) {
    const key = row.runSettingsKey ?? row.id;
    if (row.settings === null || selected.has(key)) continue;
    selected.set(key, {
      kind: "set-if-missing",
      path: ["landingRunSettingsByDraftId", key],
      value: {
        settings: row.settings,
        followsDefault: row.accountFollowsDefault === true,
      },
    });
  }
  return [...selected.values()];
}

/** Runs in main so the first admitted account owns old copies in all saved windows. */
export class LegacyLandingPickMigration {
  private current: BoundLegacyLandingAccount | null = null;
  private running: Promise<void> | null = null;
  private retry: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    private readonly windows: LegacyLandingWindows,
    private readonly preferences: DesktopStateService,
  ) {}

  accountBound(accountId: string, admitted: () => boolean): void {
    this.current = { accountId, admitted };
    this.start();
  }

  /**
   * Starts no further step, and resolves once the running copy has ended. A
   * step under way finishes; the next launch repeats whatever is left.
   */
  dispose(): Promise<void> {
    this.disposed = true;
    if (this.retry !== null) clearTimeout(this.retry);
    return this.running ?? Promise.resolve();
  }

  private start(): void {
    if (this.disposed || this.running !== null || this.current === null) return;
    const account = this.current;
    this.running = this.copy({
      accountId: account.accountId,
      admitted: () => !this.disposed && account.admitted(),
    }).then(
      (again) => this.finish(account, again),
      () => this.finish(account, true),
    );
  }

  private finish(account: BoundLegacyLandingAccount, again: boolean): void {
    this.running = null;
    if (this.disposed) return;
    if (this.current !== account) {
      this.start();
      return;
    }
    if (!again || this.retry !== null) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.start();
    }, RETRY_DELAY_MS);
    this.retry.unref();
  }

  private async copy(account: BoundLegacyLandingAccount): Promise<boolean> {
    await this.windows.prepareLegacyLandingSnapshots();
    if (this.disposed || !account.admitted()) return false;
    const sources = legacySources(this.windows);
    if (sources.size === 0) {
      await this.windows.clearLegacyLandingSources(sources);
      return false;
    }
    if (!account.admitted()) return false;
    const hash = accountBucketHash(account.accountId);
    const owner = this.windows.legacyLandingAccount();
    if (owner !== null && owner !== hash) return false;
    const eligibility = await this.preferences.legacyLandingEligibility(
      account.accountId,
    );
    if (!account.admitted()) return false;
    if (eligibility === "pending") return true;
    await this.windows.claimLegacyLandingAccount(hash);
    if (!account.admitted()) return false;
    if (eligibility === "retired") {
      await this.windows.clearLegacyLandingSources(sources);
      return legacySources(this.windows).size > 0;
    }
    const result = await this.preferences.importLegacyLandingPicks(
      account.accountId,
      { version: 2, fields: importFields(sources) },
      () => this.windows.retiredLandingPickKeys(account.accountId),
      account.admitted,
    );
    if (!account.admitted() || result === "stale") return false;
    if (result === "pending") return true;
    await this.windows.clearLegacyLandingSources(sources);
    return legacySources(this.windows).size > 0;
  }
}
