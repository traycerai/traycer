import type { CreditsVisit } from "@/hooks/sandboxes/use-payer-credits";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { ProviderDestination } from "@/stores/settings/settings-host-scope-store";
import type { SettingsSectionId } from "@/lib/settings-sections";

export type SystemOverlayKind = "history" | "settings";

export type SystemModalKind = SystemOverlayKind;

export interface SystemModalActive {
  readonly kind: SystemOverlayKind;
  readonly section: SettingsSectionId | null;
}

/**
 * The Auto mode policy section a prepared rule lands in. The four headings the
 * host parses (`Environment`, `Allow`, `Soft deny`, `Hard deny`), spelled as
 * the Permissions ▸ Rules tab keys them.
 */
export type SettingsRuleDraftSection =
  | "environment"
  | "allow"
  | "softDeny"
  | "hardDeny";

/**
 * A rule a surface prepared for the user to review and save, never saved by
 * itself: the Rules tab appends `text` to `section` and leaves the tab dirty.
 */
export interface SettingsRuleDraft {
  readonly section: SettingsRuleDraftSection;
  readonly text: string;
}

/** The account Settings ▸ Billing was opened for, by a card or an address. */
export interface CreditsDestination {
  readonly payer: AccountContext;
  /**
   * The open's act in the Environment pick store: the page shows `payer` only
   * while no later act happened, so a pick made since wins.
   */
  readonly act: number;
  /** The opener's own read of `payer`, which the page goes on with. */
  readonly visit: CreditsVisit | null;
}

export interface OpenSettingsModalOpts {
  readonly credits?: CreditsDestination;
  readonly provider?: ProviderDestination;
  readonly placement?: { readonly scopeKey: string; readonly hostName: string };
  readonly section: SettingsSectionId | null;
  readonly resetToGeneral: boolean;
  /**
   * A tab inside `section` to land on, or `null` for the section's own
   * default. A plain string because each page names its own tabs; a page
   * ignores a tab it does not have.
   */
  readonly tab: string | null;
  /** A prepared rule for the Permissions page, or `null`. */
  readonly draft: SettingsRuleDraft | null;
  /**
   * The machine the caller has in mind, for a page whose controls act on one
   * machine: the Permissions page scopes Settings to it before showing `tab`.
   * A composer's "Permission settings…" and an approval card's links name
   * their tab's bound host, so a judge or rule change lands on the machine the
   * conversation runs on. A provider destination with `null` opens the environment.
   */
  readonly hostId: string | null;
  /**
   * Settings did not open after all: the tab controller refused its tab or gave
   * its turn to a newer one, or the person went elsewhere first. For a caller
   * that left something behind for the page to pick up.
   */
  readonly onRejected?: () => void;
  /** Settings is up on the page asked for: the other end of `onRejected`. */
  readonly onShown?: () => void;
}

/**
 * {@link OpenSettingsModalOpts} without the host, for a surface inside a tab:
 * the tab binds its host for life, so the tab supplies `hostId` where it hands
 * the opener down and the surface cannot name another machine.
 */
export type TabHostSettingsOpts = Omit<OpenSettingsModalOpts, "hostId">;
