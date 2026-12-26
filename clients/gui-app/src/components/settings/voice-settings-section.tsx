import { type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { EnumSelect } from "@/components/settings/settings-enum-select";
import { SettingsRow } from "@/components/settings/settings-row";
import { Switch } from "@/components/ui/switch";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  Analytics,
  AnalyticsEvent,
  trackSettingChanged,
} from "@/lib/analytics";
import { callVoiceLabel } from "@/lib/voice/call-voice";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import { useVoiceAvailabilityQuery } from "@/hooks/voice/use-voice-availability-query";

export function VoiceSettingsSection(): ReactNode {
  const availability = useSettingsAvailabilityContext();
  const { voiceInputEnabled, setVoiceInputEnabled } = useSettingsStore(
    useShallow((s) => ({
      voiceInputEnabled: s.voiceInputEnabled,
      setVoiceInputEnabled: s.setVoiceInputEnabled,
    })),
  );

  // A mobile app without its own recognizer does not dictate at all
  // (`useDictationAvailability`), so this row would be a toggle for something
  // the build will not do. Hide it there.
  if (!GENERAL.definitions.voiceInput.availableWhen(availability)) return null;

  return (
    <SettingsRow
      row={GENERAL.definitions.voiceInput}
      control={
        <Switch
          checked={voiceInputEnabled}
          onCheckedChange={(enabled) => {
            Analytics.getInstance().track(
              enabled
                ? AnalyticsEvent.VoiceEnabled
                : AnalyticsEvent.VoiceDisabled,
              { source: "direct_ui" },
            );
            setVoiceInputEnabled(enabled);
          }}
          aria-label="Voice input"
        />
      }
    />
  );
}

/** The list's value for following the server's default: no voice can be named so. */
const DEFAULT_VOICE = ":default";

/**
 * The voice calls speak in on this device, from the voices the server offers;
 * nothing while it offers none. A chosen voice the server no longer offers
 * stays the choice, and the row says which voice speaks until it is back.
 */
export function CallVoiceSettingsRow(): ReactNode {
  const { data } = useVoiceAvailabilityQuery(true);
  const chosen = useSettingsStore((s) => s.callVoice);
  const setCallVoice = useSettingsStore((s) => s.setCallVoice);
  if (data?.available !== true || data.voiceSelection === null) return null;
  const { voices, defaultVoice } = data.voiceSelection;
  const missing = chosen !== null && !voices.includes(chosen) ? chosen : null;
  const labels: Record<string, string> = {
    [DEFAULT_VOICE]: `Default (${callVoiceLabel(defaultVoice)})`,
    ...Object.fromEntries(
      voices.map((voice) => [voice, callVoiceLabel(voice)]),
    ),
    ...(missing === null
      ? {}
      : { [missing]: `${callVoiceLabel(missing)} (unavailable)` }),
  };
  const row = GENERAL.definitions.callVoice;
  return (
    <SettingsRow
      row={row}
      status={
        missing === null
          ? undefined
          : `${callVoiceLabel(missing)} isn't available now, so calls use ${callVoiceLabel(defaultVoice)}.`
      }
      control={
        <EnumSelect
          labels={labels}
          value={chosen ?? DEFAULT_VOICE}
          isValue={(value): value is string => Object.hasOwn(labels, value)}
          onValueChange={(value) => {
            trackSettingChanged("general", "callVoice");
            setCallVoice(value === DEFAULT_VOICE ? null : value);
          }}
          ariaLabel={row.label}
        />
      }
    />
  );
}
