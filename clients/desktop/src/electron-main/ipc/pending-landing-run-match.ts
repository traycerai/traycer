import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  chatRunSettingsSchema,
  type ChatRunSettings,
} from "@traycer/protocol/persistence/epic/schemas";
import { jsonValuesEqual } from "@/lib/json-values-equal";

const settingsFields = {
  harnessId: true,
  model: true,
  permissionMode: true,
  reasoningEffort: true,
  serviceTier: true,
  agentMode: true,
  profileId: true,
  profileBinding: true,
  ultracode: true,
} satisfies Record<keyof ChatRunSettings, true>;

/** A pending send's settings, normalized only as the landing draft does. */
export function pendingLandingRunExpectation(
  pendingSettings: unknown,
): {
  readonly selection: {
    readonly settings: ChatRunSettings;
    readonly followsDefault: false;
  };
  readonly matches: (selection: unknown) => boolean;
} | null {
  if (
    !isFieldRecord(pendingSettings) ||
    Object.keys(pendingSettings).some(
      (key) => !Object.hasOwn(settingsFields, key),
    )
  )
    return null;
  const pending = chatRunSettingsSchema.safeParse(pendingSettings);
  if (!pending.success) return null;
  const expected = { ...pending.data, ultracode: false };
  const matches = (selection: unknown): boolean => {
    if (
      !isFieldRecord(selection) ||
      selection.followsDefault !== false ||
      !Object.hasOwn(selection, "settings") ||
      Object.keys(selection).some(
        (key) => key !== "settings" && key !== "followsDefault",
      ) ||
      !isFieldRecord(selection.settings) ||
      Object.keys(selection.settings).some(
        (key) => !Object.hasOwn(settingsFields, key),
      )
    )
      return false;
    const actual = chatRunSettingsSchema.safeParse(selection.settings);
    return actual.success && jsonValuesEqual(actual.data, expected);
  };
  return { selection: { settings: expected, followsDefault: false }, matches };
}
