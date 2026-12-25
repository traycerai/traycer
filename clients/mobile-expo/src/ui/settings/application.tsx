import { createContext, useContext } from "react";
import { View } from "react-native";
import {
  Picker,
  Read,
  Row,
  Toggle,
  rpc,
  useSave,
  type Remote,
} from "./controls";

export const SamplePreferences = createContext<{
  values: Record<string, string | boolean>;
  update: (key: string, value: string | boolean) => void;
} | null>(null);

export function Preference({
  label,
  options,
  detail,
  checked,
}: {
  label: string;
  options?: readonly string[];
  detail?: string;
  checked?: boolean;
}) {
  const sample = useContext(SamplePreferences);
  if (!sample) return <Row label={label} detail="Unavailable on this device" />;
  const stored = sample.values[label];
  if (!options)
    return (
      <Toggle
        label={label}
        detail={detail}
        value={typeof stored === "boolean" ? stored : (checked ?? false)}
        onChange={(next) => sample.update(label, next)}
      />
    );
  return (
    <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 6 }}>
      <Row label={label} detail={detail} />
      <Picker
        label={label}
        options={options}
        value={typeof stored === "string" ? stored : options[0]}
        onChange={(next) => sample.update(label, next)}
      />
    </View>
  );
}

export function Archive({ remote }: { remote: Remote | null }) {
  const label = "Archive idle agents automatically";
  const { save, saving } = useSave();
  if (remote === null) return <Preference label={label} />;
  return (
    <Read
      label="auto-archive settings"
      load={() => rpc(remote, "chatAutoArchive.get", {})}
    >
      {({ policy, bounds }, refresh) => {
        const enabled = policy?.enabled ?? false;
        const includeUserCreated = policy?.includeUserCreated ?? false;
        const idleSeconds =
          policy?.idleSeconds ??
          Math.min(bounds.maxSeconds, Math.max(bounds.minSeconds, 3600));
        const durations = [
          ...new Set(
            [idleSeconds, 900, 1800, 3600, 14400, 86400, 604800].filter(
              (n) => n >= bounds.minSeconds && n <= bounds.maxSeconds,
            ),
          ),
        ]
          .sort((a, b) => a - b)
          .map(String);
        const update = (change: {
          enabled?: boolean;
          includeUserCreated?: boolean;
          idleSeconds?: number;
        }) => {
          void save(
            () =>
              rpc(remote, "chatAutoArchive.set", {
                enabled,
                includeUserCreated,
                idleSeconds,
                ...change,
              }),
            refresh,
          );
        };
        return (
          <View pointerEvents={saving ? "none" : "auto"}>
            <Toggle
              label={label}
              value={enabled}
              onChange={(value) => update({ enabled: value })}
            />
            {enabled && (
              <>
                <Toggle
                  label="Include agents you started"
                  value={includeUserCreated}
                  onChange={(value) => update({ includeUserCreated: value })}
                />
                <Row label="When">
                  <Picker
                    label="Idle for"
                    value={String(idleSeconds)}
                    options={durations}
                    display={(value) =>
                      Number(value) % 3600 === 0
                        ? Number(value) / 3600 + " h"
                        : Number(value) % 60 === 0
                          ? Number(value) / 60 + " min"
                          : value + " s"
                    }
                    onChange={(value) => update({ idleSeconds: Number(value) })}
                  />
                </Row>
              </>
            )}
          </View>
        );
      }}
    </Read>
  );
}
