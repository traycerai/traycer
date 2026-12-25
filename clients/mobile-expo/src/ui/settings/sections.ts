import {
  DEV_ONLY_SETTINGS_SECTION_IDS,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_GROUPS,
  shownSettingsSection,
  visibleSettingsSections,
  type SettingsSection,
  type SettingsSectionGroupId,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import {
  environmentSectionShown,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  searchSettings,
  type SettingsSearchResult,
} from "@/lib/settings-search/settings-search";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import { APP_DIAGNOSTICS } from "@/components/settings/panels/app-diagnostics-settings.definitions";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { SFSymbol } from "expo-symbols";

export { shownSettingsSection, type SettingsSectionId };

/** A section, or a name the app's older links use for one. */
export type Section = SettingsSectionId | "Usage" | "Overview";

export function sectionId(section: Section): SettingsSectionId {
  if (section === "Usage") return "usage";
  if (section === "Overview") return "host";
  return shownSettingsSection(section);
}

export const symbols: Readonly<Record<SettingsSectionId, SFSymbol>> = {
  "getting-started": "checklist",
  general: "gearshape",
  appearance: "paintpalette",
  layout: "rectangle.bottomthird.inset.filled",
  browser: "globe",
  "opening-behavior": "macwindow.on.rectangle",
  "app-notifications": "speaker.wave.2",
  alerts: "bell.badge",
  keybindings: "keyboard",
  "app-diagnostics": "waveform.path.ecg",
  devices: "checkmark.shield",
  "link-phone": "qrcode",
  usage: "chart.xyaxis.line",
  credits: "creditcard",
  notifications: "bell",
  "delete-account": "person.crop.circle.badge.xmark",
  environments: "cloud",
  host: "desktopcomputer",
  worktrees: "arrow.triangle.branch",
  providers: "square.stack.3d.up",
  "mcp-servers": "powerplug",
  skills: "sparkles",
  permissions: "key",
  "message-review": "text.bubble",
  agents: "cpu",
  fallback: "arrow.triangle.swap",
  shell: "terminal",
  "browser-agent-access": "cursorarrow.click",
  secrets: "lock",
  sandboxes: "shippingbox",
  storage: "internaldrive",
  members: "person.2",
  "agent-definitions": "doc.text",
  "machine-setup": "wrench.adjustable",
  diagnostics: "waveform.path.ecg",
  "dev-artifact-proof": "hammer",
  "dev-canvas-proof": "hammer",
};

export interface SectionRow {
  readonly id: SettingsSectionId;
  readonly label: string;
}

export interface SectionGroup {
  readonly id: SettingsSectionGroupId;
  readonly label: string;
  readonly rows: readonly SectionRow[];
}

/**
 * The reference phone app leaves Diagnostics out, because its page there has
 * only desktop controls. This app's page lists what failed on the phone.
 */
function offeredSections(): readonly SettingsSection[] {
  return [
    ...visibleSettingsSections(),
    ...SETTINGS_SECTIONS.filter(({ id }) => id === "app-diagnostics"),
  ];
}

/**
 * The reference phone app's list, in its order and with its rules: the guide
 * goes when it is complete, a Local computer's Hosts reads "Host", and Message
 * review is an environment admin's.
 */
export function sectionGroups(
  pick: EnvironmentPick,
  canReviewMessages: boolean,
  guideComplete: boolean,
): readonly SectionGroup[] {
  const offered = offeredSections().filter(
    ({ id }) =>
      id !== "environments" &&
      !DEV_ONLY_SETTINGS_SECTION_IDS.has(id) &&
      (id !== "message-review" || canReviewMessages),
  );
  return SETTINGS_SECTION_GROUPS.filter(
    ({ id }) => id !== "guide" || !guideComplete,
  ).map(({ id, label }) => ({
    id,
    label,
    rows: offered
      .filter(
        (section) =>
          section.group === id &&
          (id !== "personal" || environmentSectionShown(pick, section.id)),
      )
      .map((section) => ({
        id: section.id,
        label:
          section.id === "host" && pick.kind === "local"
            ? "Host"
            : section.label,
      })),
  }));
}

export function sectionLabel(
  id: SettingsSectionId,
  pick: EnvironmentPick,
): string {
  if (id === "host" && pick.kind === "local") return "Host";
  return offeredSections().find((row) => row.id === id)?.label ?? "";
}

// This app has no desktop bridges.
export const availability: SettingsAvailabilityContext = {
  runnerHost: null,
  featureSettings: null,
  mobileApp: true,
  phoneLayout: true,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackSetPiecesOffered: false,
  soundtrackOn: false,
};

const voiceInput = GENERAL.definitions.voiceInput.anchor;

/** The Diagnostics page as a result, which the phone's index leaves out. */
function diagnosticsResults(query: string): readonly SettingsSearchResult[] {
  const typed = query.trim().toLowerCase();
  if (typed === "") return [];
  return APP_DIAGNOSTICS.entries
    .filter(
      ({ kind, label, keywords }) =>
        kind === "section" &&
        [label, ...keywords].some((word) =>
          word.toLowerCase().startsWith(typed),
        ),
    )
    .map((entry) => ({
      entry,
      sectionLabel: entry.label,
      scopeLabel:
        SETTINGS_SECTION_GROUPS.find(({ id }) => id === "app")?.label ?? "",
    }));
}

/**
 * The rows and pages that answer a search, best first. `shell` says which of
 * the phone's own rows exist, such as Push notifications.
 */
export function findSettings(
  query: string,
  shell: IRunnerHost | null,
  pick: EnvironmentPick,
  canReviewMessages: boolean,
): readonly SettingsSearchResult[] {
  const context = { ...availability, runnerHost: shell };
  const results = [...searchSettings(query, context)];
  // The index leaves Voice input out unless the shell brings the recognizer
  // today's app uses. This app listens with its own.
  const everywhere = searchSettings(query, { ...context, mobileApp: false });
  const rank = everywhere.findIndex(({ entry }) => entry.anchor === voiceInput);
  const voice = everywhere[rank];
  if (voice !== undefined) {
    const better = new Set(everywhere.slice(0, rank).map(({ entry }) => entry));
    const after = results.findLastIndex(({ entry }) => better.has(entry));
    results.splice(after + 1, 0, voice);
  }
  return [...diagnosticsResults(query), ...results].filter(
    ({ entry }) =>
      !DEV_ONLY_SETTINGS_SECTION_IDS.has(entry.section) &&
      (entry.section !== "message-review" || canReviewMessages) &&
      environmentSectionShown(pick, entry.section),
  );
}
