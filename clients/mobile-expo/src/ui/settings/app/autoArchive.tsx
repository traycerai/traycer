import { useRef, useState } from "react";
import { Alert } from "react-native";
import type { ChatAutoArchiveSetRequest } from "@traycer/protocol/host/chat-auto-archive/contracts";
import {
  CHAT_AUTO_ARCHIVE_ON_FOOTNOTE,
  CHAT_AUTO_ARCHIVE_READ_ERROR_STATUS,
  IDLE_UNIT_LABELS,
  IDLE_UNIT_SECONDS,
  chatAutoArchiveShownPolicy,
  formatIdleSeconds,
  idleDurationError,
  idlePresetsWithin,
  idleUnitFor,
  idleUnitsFor,
  type IdleUnit,
} from "@/components/settings/panels/chat-auto-archive-copy";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import {
  Choice,
  Field,
  Group,
  Row,
  rpc,
  Toggle,
  useReading,
  type Remote,
} from "../controls";
import { useSettings } from "../frame";

const row = GENERAL.definitions.chatAutoArchive;

export function AutoArchive() {
  const { remote } = useSettings();
  return remote === null ? null : <Policy remote={remote} />;
}

function Policy({ remote }: { remote: Remote }) {
  const reading = useReading("auto-archive", () =>
    rpc(remote, "chatAutoArchive.get", {}),
  );
  const [newest, setNewest] = useState<ChatAutoArchiveSetRequest | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const { data } = reading;
  const current = newest ?? chatAutoArchiveShownPolicy(data ?? undefined);

  // The last write wins on the server, so writes go in the order they were
  // made and the row shows the newest one until all have settled.
  function save(change: Partial<ChatAutoArchiveSetRequest>) {
    const next = { ...current, ...change };
    setNewest(next);
    queue.current = queue.current.then(async () => {
      try {
        await rpc(remote, "chatAutoArchive.set", next);
      } catch {
        Alert.alert("Couldn't save the auto-archive setting.");
      }
      await reading.refresh();
      setNewest((held) => (held === next ? null : held));
    });
  }

  if (data === null)
    return (
      <Group>
        <Row
          label={row.label}
          detail={
            reading.failed
              ? CHAT_AUTO_ARCHIVE_READ_ERROR_STATUS
              : (row.description ?? undefined)
          }
          busy={!reading.failed}
          chevron={false}
          onPress={reading.failed ? () => void reading.refresh() : undefined}
          value={reading.failed ? "Try again" : undefined}
        />
      </Group>
    );
  const presets = idlePresetsWithin(data.bounds);
  return (
    <Group footer={current.enabled ? CHAT_AUTO_ARCHIVE_ON_FOOTNOTE : undefined}>
      <Toggle
        label={row.label}
        detail={row.description ?? undefined}
        value={current.enabled}
        onChange={(enabled) => save({ enabled })}
      />
      {current.enabled && (
        <Threshold
          key={current.idleSeconds}
          seconds={current.idleSeconds}
          presets={presets}
          bounds={data.bounds}
          onCommit={(idleSeconds) => save({ idleSeconds })}
        />
      )}
      {current.enabled && (
        <Toggle
          label="Include agents I started"
          value={current.includeUserCreated}
          onChange={(includeUserCreated) => save({ includeUserCreated })}
        />
      )}
    </Group>
  );
}

function Threshold({
  seconds,
  presets,
  bounds,
  onCommit,
}: {
  seconds: number;
  presets: readonly number[];
  bounds: { readonly minSeconds: number; readonly maxSeconds: number };
  onCommit: (seconds: number) => void;
}) {
  const shownUnit = idleUnitFor(seconds);
  const [custom, setCustom] = useState(!presets.includes(seconds));
  const [amount, setAmount] = useState(
    String(seconds / IDLE_UNIT_SECONDS[shownUnit]),
  );
  const [unit, setUnit] = useState<IdleUnit>(shownUnit);
  const [error, setError] = useState<string | null>(null);

  function commit(nextUnit: IdleUnit) {
    const problem = idleDurationError(amount, nextUnit, bounds);
    setError(problem);
    const next = Number(amount.trim()) * IDLE_UNIT_SECONDS[nextUnit];
    if (problem === null && next !== seconds) onCommit(next);
  }

  return (
    <>
      <Choice
        label="Archive after"
        detail="Time since the agent's last activity"
        options={[...presets.map(String), "custom"]}
        value={custom ? "custom" : String(seconds)}
        display={(option) =>
          option === "custom" ? "Custom…" : formatIdleSeconds(Number(option))
        }
        onChange={(option) => {
          if (option === "custom") {
            setCustom(true);
            return;
          }
          setCustom(false);
          onCommit(Number(option));
        }}
      />
      {custom && (
        <>
          <Field
            label="Custom idle time"
            value={amount}
            onChange={setAmount}
            keyboard="number-pad"
            onBlur={() => commit(unit)}
          />
          <Choice
            label="Unit"
            detail={error ?? undefined}
            options={idleUnitsFor(shownUnit)}
            value={unit}
            display={(option) => IDLE_UNIT_LABELS[option]}
            onChange={(next) => {
              setUnit(next);
              commit(next);
            }}
          />
        </>
      )}
    </>
  );
}
