import { z } from "zod";
import {
  NOTIFICATION_CHIME_EVENT_TYPES,
  NOTIFICATION_CHIME_SOUNDS,
} from "@/lib/notifications/notification-chime";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { ACTION_IDS, getDefaultBindings } from "@/lib/keybindings/actions";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { THEME_PRESETS, type ThemePreset } from "@/lib/theme-presets";
import {
  themeDefinitionSchema,
  type ThemeDefinition,
} from "@/lib/themes/theme-definition";
import { THEME_LIBRARY_UNREADABLE } from "@/lib/themes/theme-library-operations";
import {
  LAST_PICK_SETTING,
  runPickSchema,
  useAccountLastPickStore,
} from "@/stores/composer/account-last-pick-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/** One setting that follows the account. Every value is JSON. */
export interface AccountSetting {
  readonly name: string;
  /** What this app starts with. */
  readonly initial: unknown;
  /**
   * No store saves it: a window takes it from the saved record of the settings
   * that follow the account, and follows what other windows write there.
   */
  readonly inMemory: boolean;
  /** The value on this device, or `null` when there is nothing to send. */
  readonly read: () => unknown;
  /** `raw` as this app understands it, or `null` when it does not. */
  readonly parse: (raw: unknown) => ParsedSetting | null;
}

export interface ParsedSetting {
  readonly value: unknown;
  /**
   * Puts the value on this device. Answers what the device and the cloud now
   * agree on, or `null` when it was not saved. `isCurrent` turns false once
   * the person it is for is gone, and nothing more may be written. `agreed` is
   * the account's value before this one, or `null` when there is none.
   */
  readonly put: (isCurrent: () => boolean, agreed: unknown) => Promise<unknown>;
}

function accountSetting<T>(setting: {
  readonly name: string;
  readonly schema: z.ZodType<T>;
  readonly initial: T | null;
  readonly inMemory: boolean;
  readonly read: () => T | null;
  readonly put: (
    value: T,
    isCurrent: () => boolean,
    agreed: T | null,
  ) => Promise<T | null>;
}): AccountSetting {
  return {
    name: setting.name,
    initial: setting.initial,
    inMemory: setting.inMemory,
    read: setting.read,
    parse: (raw) => {
      const parsed = setting.schema.safeParse(raw);
      if (!parsed.success) return null;
      const value = parsed.data;
      return {
        value,
        put: (isCurrent, agreed) =>
          setting.put(
            value,
            isCurrent,
            setting.schema.safeParse(agreed).data ?? null,
          ),
      };
    },
  };
}

/** A setting one store holds and one call saves; read back, as it may tidy. */
function storedSetting<T>(setting: {
  readonly name: string;
  readonly schema: z.ZodType<T>;
  readonly initial: T | null;
  readonly read: () => T | null;
  readonly set: (value: T) => void;
}): AccountSetting {
  const { set, ...rest } = setting;
  return accountSetting({
    ...rest,
    inMemory: false,
    put: (value) => {
      set(value);
      return Promise.resolve(setting.read());
    },
  });
}

/** The own theme chosen for one appearance, a preset's id, or neither. */
type LookSide = ThemeDefinition | ThemePreset | null;

interface ThemeLook {
  readonly preset: ThemePreset;
  readonly light: LookSide;
  readonly dark: LookSide;
}

const presetSchema = z.custom<ThemePreset>((value) =>
  THEME_PRESETS.some((preset) => preset.id === value),
);

const lookSideSchema = (appearance: "light" | "dark") =>
  z.union([
    z.null(),
    presetSchema,
    themeDefinitionSchema.refine((theme) => theme.appearance === appearance),
  ]);

const lookSchema = z.object({
  preset: presetSchema,
  light: lookSideSchema("light"),
  dark: lookSideSchema("dark"),
});

function readLook(): ThemeLook {
  const { themes, selected } = useThemeLibraryStore.getState();
  const side = (appearance: "light" | "dark"): LookSide =>
    themes.find(
      (theme) =>
        theme.id === selected[appearance] && theme.appearance === appearance,
    ) ??
    THEME_PRESETS.find((preset) => preset.id === selected[appearance])?.id ??
    null;
  return {
    preset: useSettingsStore.getState().themePreset,
    light: side("light"),
    dark: side("dark"),
  };
}

function sideId(side: LookSide): string | null {
  return typeof side === "object" ? (side?.id ?? null) : side;
}

function ownThemes(look: ThemeLook | null): ThemeDefinition[] {
  return [look?.light, look?.dark].filter(
    (side): side is ThemeDefinition =>
      typeof side === "object" && side !== null,
  );
}

/**
 * One save of the library, then the preset. The person can pick another look
 * while the save is away: theirs stays, and the answer is `look`, so that
 * theirs counts as a change to it. An own theme saved here under the id of one
 * in `look` stays too, unless it is the version of the `agreed` look.
 */
async function putLook(
  look: ThemeLook,
  isCurrent: () => boolean,
  agreed: ThemeLook | null,
): Promise<ThemeLook | null> {
  const library = () => useThemeLibraryStore.getState();
  const from = library().selected;
  const to = { light: sideId(look.light), dark: sideId(look.dark) };
  const presetBefore = useSettingsStore.getState().themePreset;
  const missing = ownThemes(look).filter(
    (side) => !library().themes.some((theme) => jsonValuesEqual(theme, side)),
  );
  if (missing.length > 0 || !jsonValuesEqual(from, to)) {
    if (!(await library().adoptThemes(missing, from, to, ownThemes(agreed))))
      return null;
    if (!isCurrent()) return null;
    if (
      useSettingsStore.getState().themePreset !== presetBefore ||
      !jsonValuesEqual(library().selected, to)
    )
      return look;
  }
  // Not `setThemePreset`: that clears the selection by itself, and later.
  useSettingsStore.setState({ themePreset: look.preset });
  return readLook();
}

/** A key of the person's own, none on purpose, or whatever the app gives. */
const shortcutSchema = z.union([
  z.strictObject({ chord: z.string().min(1).nullable() }),
  z.strictObject({ default: z.literal(true) }),
]);

/**
 * One setting per action, so that two devices can change two keys. A browser
 * keeps some keys to itself and starts on others, so the website's keys and
 * the desktop app's are apart. The phone app has none.
 *
 * A key on this app's default says only that, never which key it is: a later
 * default still reaches the person, and resetting a changed key is a change.
 */
function shortcutSettings(): readonly AccountSetting[] {
  if (isMobileApp()) return [];
  const kind = isWebApp() ? "web" : "desktop";
  const defaults = getDefaultBindings();
  return ACTION_IDS.map((action) =>
    storedSetting<z.infer<typeof shortcutSchema>>({
      name: `shortcuts.${kind}.${action}`,
      schema: shortcutSchema,
      initial: { default: true },
      read: () => {
        const chord = useKeybindingStore.getState().bindings[action];
        return chord === defaults[action] ? { default: true } : { chord };
      },
      set: (shortcut) => {
        const { setBinding, clearBinding } = useKeybindingStore.getState();
        const chord = "default" in shortcut ? defaults[action] : shortcut.chord;
        if (chord === null) clearBinding(action);
        else setBinding(action, chord);
      },
    }),
  );
}

const settingsDefaults = useSettingsStore.getInitialState();

const FIXED_SETTINGS: readonly AccountSetting[] = [
  storedSetting({
    name: "theme.mode",
    schema: z.enum(["system", "light", "dark"]),
    initial: settingsDefaults.theme,
    read: () => useSettingsStore.getState().theme,
    set: (theme) => {
      useSettingsStore.getState().setTheme(theme);
    },
  }),
  accountSetting<ThemeLook>({
    name: "theme.look",
    schema: lookSchema,
    initial: { preset: settingsDefaults.themePreset, light: null, dark: null },
    inMemory: false,
    // A library that cannot be read says nothing about what was chosen.
    read: () =>
      useThemeLibraryStore.getState().error === THEME_LIBRARY_UNREADABLE
        ? null
        : readLook(),
    put: putLook,
  }),
  ...NOTIFICATION_CHIME_EVENT_TYPES.flatMap((kind) => [
    storedSetting({
      name: `alerts.sound.${kind}`,
      schema: z.enum(NOTIFICATION_CHIME_SOUNDS),
      initial: settingsDefaults.notificationChimeSounds[kind],
      read: () => useSettingsStore.getState().notificationChimeSounds[kind],
      set: (sound) => {
        useSettingsStore
          .getState()
          .setNotificationChimeSoundForEvent(kind, sound);
      },
    }),
    storedSetting({
      name: `alerts.notify.${kind}`,
      schema: z.boolean(),
      initial: settingsDefaults.notificationNotify[kind],
      read: () => useSettingsStore.getState().notificationNotify[kind],
      set: (notify) => {
        useSettingsStore.getState().setNotificationNotifyForEvent(kind, notify);
      },
    }),
  ]),
  storedSetting({
    name: "tour.completedAt",
    schema: z.number(),
    initial: null,
    read: () => useOnboardingStore.getState().completedAt,
    set: (completedAt) => {
      useOnboardingStore.setState({ completedAt });
    },
  }),
  accountSetting({
    name: LAST_PICK_SETTING,
    schema: runPickSchema,
    initial: null,
    inMemory: true,
    read: () => useAccountLastPickStore.getState().pick,
    put: (pick) => {
      useAccountLastPickStore.setState({ pick });
      return Promise.resolve(pick);
    },
  }),
];

/**
 * Every setting that follows the account, and the only place that knows one
 * by name. What is not here stays on the device. Asked for when a person is
 * in: the website says that it is one only after this file has loaded.
 */
export function accountSettings(): readonly AccountSetting[] {
  return [...FIXED_SETTINGS, ...shortcutSettings()];
}

/**
 * Takes what tells of the person, not of the device, off this device: another
 * one has signed in. The look, the sounds and the keys stay as they are.
 */
export function forgetPreviousPerson(): void {
  if (isWebApp()) useOnboardingStore.setState({ completedAt: null });
  useAccountLastPickStore.setState({ pick: null });
}

/** The saved records the settings above live in. */
export const ACCOUNT_SETTINGS_SOURCE_KEYS: readonly string[] = [
  persistKey(STORE_KEYS.settings),
  persistKey(STORE_KEYS.themeLibrary),
  persistKey(STORE_KEYS.onboarding),
  persistKey(STORE_KEYS.keybinding),
];

/** Hear a change to any store the settings above live in. */
export function subscribeAccountSettings(listener: () => void): () => void {
  const offs = [
    useSettingsStore.subscribe(listener),
    useThemeLibraryStore.subscribe(listener),
    useOnboardingStore.subscribe(listener),
    useKeybindingStore.subscribe(listener),
    useAccountLastPickStore.subscribe(listener),
  ];
  return () => {
    for (const off of offs) off();
  };
}
