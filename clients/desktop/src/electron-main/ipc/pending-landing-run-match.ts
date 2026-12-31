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

/**
 * A pending send's settings, normalized only as the landing draft does, and
 * whether its account still follows the default.
 */
export function pendingLandingRunExpectation(
  send: Readonly<Record<string, unknown>>,
): {
  readonly selection: {
    readonly settings: ChatRunSettings;
    readonly followsDefault: boolean;
  };
  readonly matches: (selection: unknown) => boolean;
} | null {
  const pendingSettings = send.settings;
  const followsDefault = send.accountFollowsDefault === true;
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
      selection.followsDefault !== followsDefault ||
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
  return { selection: { settings: expected, followsDefault }, matches };
}
