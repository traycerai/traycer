import { useState } from "react";
import { STORAGE } from "@/components/settings/environment/storage-page.definitions";
import { rowOf } from "../../app/definition";
import {
  Choice,
  Group,
  Note,
  Page,
  Pending,
  Row,
  Toggle,
} from "../../controls";
import type { Environment } from "../../environments";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { useOpenHost } from "../hosts/open";
import { itemAt, itemsOf, type ItemAddress } from "../shell/items";
import { Problem } from "../shell/sheet";
import { itemWriter, mayEdit } from "../shell/values";
import {
  afterDays,
  afterHours,
  snapshotItem,
  snapshotPolicy,
  storageItem,
  storagePolicy,
  windowChoices,
  type SnapshotPolicy,
  type StoragePolicy,
} from "./policy";
import { TeamAutoArchive } from "./teamArchive";

const rows = STORAGE.definitions;
const idleTaskDays = [7, 14, 30, 90];
const archivedChatHours = [4, 24, 168, 720];
const snapshotDays = ["7", "30", "90", "none"] as const;

export function StoragePanel() {
  const { environments } = useSettings();
  const { selected } = environments;
  if (selected === null)
    return (
      <Page>
        <Pending
          label="storage settings"
          reading={{
            failed: environments.state === "failed",
            refresh: async () => environments.retry(),
          }}
        />
      </Page>
    );
  return selected.kind === "local" ? (
    <OwnStorage environment={selected} />
  ) : (
    <Policy key={selected.id} environment={selected} />
  );
}

/** A computer that keeps its own settings has no policy to show. */
function OwnStorage({ environment }: { environment: Environment }) {
  const openHost = useOpenHost();
  return (
    <Page>
      <Group
        footer={`Move ${environment.label} to Personal to choose this once for every computer you use.`}
      >
        <Row label="Keep agents in the cloud instead of on disk, and clear out tasks nobody has used." />
        <Row
          label="Move to Personal"
          onPress={() => openHost(environment.id, environment.label, null)}
        />
      </Group>
    </Page>
  );
}

interface Policies {
  readonly storage: StoragePolicy;
  readonly snapshots: SnapshotPolicy;
}

function Policy({ environment }: { environment: Environment }) {
  const { computer } = useSettings();
  const items = itemsOf(computer, environment.id);
  const reading = useCell(items.cell);
  const [writing, setWriting] = useState<Policies | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { data } = reading;
  const saved: Policies = {
    storage: storagePolicy(itemAt(data ?? [], storageItem)),
    snapshots: snapshotPolicy(itemAt(data ?? [], snapshotItem)),
  };
  const { storage, snapshots } = writing ?? saved;
  const disabled = !mayEdit(environment) || data === null || writing !== null;

  // An item is written whole, so a change goes with the values beside it.
  async function write(
    address: ItemAddress,
    next: Policies,
    value: StoragePolicy | SnapshotPolicy,
  ) {
    if (disabled) return;
    setWriting(next);
    setProblem(null);
    const item = itemAt(data ?? [], address);
    setProblem(await itemWriter(items, item)(address, value));
    setWriting(null);
  }
  function save(change: Partial<StoragePolicy>) {
    const value = { ...saved.storage, ...change };
    void write(storageItem, { ...saved, storage: value }, value);
  }
  function keepSnapshots(quietChatDays: SnapshotPolicy["quietChatDays"]) {
    const value = { quietChatDays };
    void write(snapshotItem, { ...saved, snapshots: value }, value);
  }

  return (
    <Page refresh={reading.refresh}>
      <Group title={rows.idleTasks.label}>
        <Toggle
          {...rowOf(rows.chats)}
          value={storage.chats}
          disabled={disabled}
          onChange={(chats) => save({ chats })}
        />
        {reading.failed && (
          <Row
            label="Couldn't read this setting."
            detail="Retry"
            symbol="arrow.clockwise"
            chevron={false}
            busy={reading.loading}
            onPress={() => void reading.refresh()}
          />
        )}
        <Window
          definition={rows.idleTaskWindow}
          none="When the disk is getting full"
          presets={idleTaskDays}
          format={afterDays}
          value={storage.idleTaskDays}
          disabled={disabled || !storage.chats}
          onChange={(days) => save({ idleTaskDays: days })}
        />
      </Group>
      <Group
        title={rows.archivedChats.label}
        footer={
          storage.chats
            ? "An archived agent returns when it receives a message."
            : undefined
        }
      >
        <Window
          definition={rows.archivedChatWindow}
          none="Never"
          presets={archivedChatHours}
          format={afterHours}
          value={storage.archivedChatHours}
          disabled={disabled}
          onChange={(hours) => save({ archivedChatHours: hours })}
        />
      </Group>
      {environment.kind === "team" && (
        <TeamAutoArchive environment={environment} />
      )}
      <Group
        title={rows.fileEditSnapshots.label}
        footer="Applies on every host in this environment."
      >
        <Choice
          {...rowOf(rows.fileEditSnapshotWindow)}
          options={snapshotDays}
          value={optionOf(snapshots.quietChatDays)}
          disabled={disabled}
          display={(value) =>
            value === "none" ? "Never" : afterDays(Number(value))
          }
          onChange={(value) => keepSnapshots(daysOf[value])}
        />
      </Group>
      {problem !== null && <Problem>{problem}</Problem>}
      {!mayEdit(environment) && <Note>View only</Note>}
    </Page>
  );
}

const daysOf = { "7": 7, "30": 30, "90": 90, none: null } as const;
const optionOf = (days: SnapshotPolicy["quietChatDays"]) =>
  days === null ? "none" : (`${days}` as const);

function Window({
  definition,
  none,
  presets,
  format,
  value,
  disabled,
  onChange,
}: {
  definition: Parameters<typeof rowOf>[0];
  none: string;
  presets: readonly number[];
  format: (value: number) => string;
  value: number | null;
  disabled: boolean;
  onChange: (value: number | null) => void;
}) {
  return (
    <Choice
      {...rowOf(definition)}
      options={["none", ...windowChoices(presets, value).map(String)]}
      value={value === null ? "none" : String(value)}
      disabled={disabled}
      display={(option) => (option === "none" ? none : format(Number(option)))}
      onChange={(option) => onChange(option === "none" ? null : Number(option))}
    />
  );
}
