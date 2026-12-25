import {
  isAllOs,
  sameConfigurationOs,
} from "@traycer-clients/shared/environment/configuration-item-os";
import type {
  EnvironmentConfigurationItemPutRequest,
  EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import type { ComputerClient } from "../../../../client";
import { cloudCall } from "../../cloud";
import { Cell } from "../cell";
import { fleetOf } from "../fleet";
import { sampleItems } from "./sample";

export type { ConfigurationItem };
export type ItemAddress = Pick<ConfigurationItem, "kind" | "key" | "os">;
export type ItemValue = EnvironmentConfigurationItemPutRequest["value"];
export type ItemAnswer = EnvironmentConfigurationItemWriteResponse;

export interface ItemWrite {
  readonly address: ItemAddress;
  /** `null` removes the item. */
  readonly value: ItemValue | null;
  /** The revision the person last saw; null creates. */
  readonly revision: number | null;
}

/** How long a saved value is shown while the reads still answer an older one. */
const HOLD_MS = 15_000;

export function sameItem(left: ItemAddress, right: ItemAddress): boolean {
  return (
    left.kind === right.kind &&
    left.key === right.key &&
    sameConfigurationOs(left.os, right.os)
  );
}

export function itemAt(
  items: readonly ConfigurationItem[],
  address: ItemAddress,
): ConfigurationItem | null {
  return items.find((item) => sameItem(item, address)) ?? null;
}

/** The rows a host takes from its environment: one for its own system first. */
export function itemsForHost(
  items: readonly ConfigurationItem[],
  kind: "variable" | "shell",
  os: HostOs | null,
): readonly ConfigurationItem[] {
  const chosen = new Map<string, ConfigurationItem>();
  for (const item of items) {
    if (item.kind !== kind) continue;
    if (!isAllOs(item.os) && item.os !== os) continue;
    if (!chosen.has(item.key) || item.os === os) chosen.set(item.key, item);
  }
  return [...chosen.values()].toSorted((left, right) =>
    left.key.localeCompare(right.key),
  );
}

interface Receipt {
  readonly address: ItemAddress;
  readonly value: ItemValue | null;
  /** The saved revision, or for a removal the one that was removed. */
  readonly revision: number;
  readonly until: number;
}

/** A read that is older than a save shows the save instead of undoing it. */
export function withReceipts(
  read: readonly ConfigurationItem[],
  receipts: readonly Receipt[],
): readonly ConfigurationItem[] {
  let items = read;
  for (const { address, value, revision } of receipts) {
    const row = itemAt(items, address);
    if (value === null) {
      if (row !== null && row.revision <= revision)
        items = items.filter((item) => item !== row);
    } else if (row === null) {
      items = [...items, itemRow(address, value, revision)];
    } else if (row.revision < revision) {
      items = items.map((item) =>
        item === row ? { ...row, value, revision } : item,
      );
    }
  }
  return items;
}

export function itemRow(
  { kind, key, os }: ItemAddress,
  value: ItemValue,
  revision: number,
): ConfigurationItem {
  return {
    kind,
    key,
    os,
    value,
    revision,
    updatedAt: Date.now(),
    writtenBy: { source: "live", hostId: null, hostName: null },
  };
}

/** Where one environment's items live: the account service, or the sample. */
export interface ItemsSource {
  read(): Promise<readonly ConfigurationItem[]>;
  write(change: ItemWrite): Promise<ItemAnswer>;
}

/** One environment's settings items, shared by every page that shows some. */
export class Items {
  readonly cell: Cell<readonly ConfigurationItem[]>;
  private receipts: readonly Receipt[] = [];

  constructor(
    private readonly source: ItemsSource,
    private readonly written: () => void,
  ) {
    this.cell = new Cell(async () => {
      const read = await source.read();
      this.receipts = this.receipts.filter(
        (receipt) => receipt.until > Date.now(),
      );
      return withReceipts(read, this.receipts);
    }, null);
  }

  async write(change: ItemWrite): Promise<ItemAnswer> {
    const answer = await this.source.write(change);
    if (answer.outcome === "saved") this.hold(change, answer.revision);
    this.written();
    await this.cell.reread();
    return answer;
  }

  private hold(change: ItemWrite, saved: number | null) {
    const { address, value } = change;
    const revision = value === null ? change.revision : saved;
    if (revision === null) return;
    const receipt: Receipt = {
      address,
      value,
      revision,
      until: Date.now() + HOLD_MS,
    };
    this.receipts = [
      ...this.receipts.filter((held) => !sameItem(held.address, address)),
      receipt,
    ];
    this.cell.set((data) => withReceipts(data ?? [], [receipt]));
  }
}

const held = new WeakMap<ComputerClient, Map<string, Items>>();

export function itemsOf(computer: ComputerClient, environmentId: string) {
  let environments = held.get(computer);
  if (environments === undefined) {
    environments = new Map();
    held.set(computer, environments);
  }
  const opened = environments.get(environmentId);
  if (opened !== undefined) return opened;
  const { accountReads: account, remote } = computer;
  const items: Items =
    account === undefined
      ? new Items(sampleItems(environmentId), () => undefined)
      : new Items(
          {
            async read() {
              const { items: rows } = await cloudCall(
                { account, remote },
                "environment.configuration.items",
                { environmentId },
              );
              return rows;
            },
            write({ address, value, revision }): Promise<ItemAnswer> {
              const { kind, os } = address;
              const request = {
                environmentId,
                kind,
                key: storedKey(items.cell.getSnapshot().data, address),
                os,
                revision,
              };
              return value === null
                ? cloudCall(
                    { account, remote },
                    "environment.configuration.items.delete",
                    request,
                  )
                : cloudCall(
                    { account, remote },
                    "environment.configuration.items.put",
                    { ...request, value, from: null },
                  );
            },
          },
          // A computer's own value sits over one of these rows.
          () => void fleetOf(computer).overrides.of(environmentId).reread(),
        );
  environments.set(environmentId, items);
  return items;
}

/** The service may keep an item under an older spelling of its key. */
function storedKey(
  items: readonly ConfigurationItem[] | null,
  address: ItemAddress,
): string {
  return itemAt(items ?? [], address)?.storedKey ?? address.key;
}
