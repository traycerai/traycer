import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  SIGN_IN_AGAIN_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  deleteHostOverride,
  listHostOverrides,
  putHostOverride,
  type HostOverridePut,
  type HostOverrideRow,
  type HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import type { ComputerClient } from "../../../../client";
import { rpc } from "../../controls";
import { Cell } from "../cell";
import { fleetOf } from "../fleet";
import { sampleOverrides } from "./sample";
import type { Written } from "./sheet";
import { changedBy, NO_ACCESS } from "./values";

const WRITE_FAILED = "Couldn't save this host's value.";

export type OverrideKind = "variable" | "host_variable" | "shell";
export type OverrideAddress = Pick<HostOverridePut, "key"> & {
  readonly kind: OverrideKind;
};

/** What one host does differently from its environment, asked without waking it. */
export class Overrides {
  readonly cell: Cell<readonly HostOverrideRow[]>;

  constructor(
    private readonly computer: ComputerClient,
    private readonly environmentId: string,
    private readonly hostId: string,
  ) {
    const { accountReads: account } = computer;
    this.cell = new Cell<readonly HostOverrideRow[]>(
      async () =>
        account === undefined
          ? sampleOverrides(hostId)
          : listHostOverrides(account.cloud, environmentId, {
              hostId,
              kind: null,
            }),
      null,
    );
  }

  /** `null` as the value makes the host use its environment's again. */
  async write(
    { kind, key }: OverrideAddress,
    value: HostOverridePut["value"] | null,
    revision: string | null,
  ): Promise<HostOverrideWriteAnswer> {
    const { computer, environmentId, hostId } = this;
    const { accountReads: account, remote } = computer;
    if (account === undefined)
      throw new Error("Sample mode saves nothing for a host.");
    const address = { environmentId, hostId, kind, key };
    let answer: HostOverrideWriteAnswer;
    if (value !== null)
      answer = await putHostOverride(account.cloud, {
        ...address,
        value,
        revision,
      });
    else if (revision !== null)
      answer = await deleteHostOverride(account.cloud, {
        ...address,
        revision,
      });
    else return { outcome: "saved", row: null };
    if (remote !== null)
      rpc(remote, "environment.readNow", { environmentId }).catch(
        () => undefined,
      );
    void fleetOf(computer).overrides.of(environmentId).reread();
    await this.cell.reread();
    return answer;
  }
}

const held = new WeakMap<ComputerClient, Map<string, Overrides>>();

export function overridesOf(
  computer: ComputerClient,
  environmentId: string,
  hostId: string,
): Overrides {
  let opened = held.get(computer);
  if (opened === undefined) {
    opened = new Map();
    held.set(computer, opened);
  }
  const key = `${environmentId}\0${hostId}`;
  const known = opened.get(key);
  if (known !== undefined) return known;
  const overrides = new Overrides(computer, environmentId, hostId);
  opened.set(key, overrides);
  return overrides;
}

function failureLine(error: unknown): string {
  if (!(error instanceof EnvironmentCloudError)) return WRITE_FAILED;
  switch (error.kind) {
    case "no_response":
      return NEEDS_CONNECTION_MESSAGE.settings;
    case "unauthorized":
      return SIGN_IN_AGAIN_MESSAGE.settings;
    case "forbidden":
      return NO_ACCESS;
    case "unavailable":
      return CLOUD_UNAVAILABLE_MESSAGE;
    case "invalid":
    case "not_readable":
    case "refused":
      return SETTINGS_REFUSED_MESSAGE;
  }
}

/**
 * The writes of one open editor, against the row the person last saw: the one
 * it opened on, then the one a refusal named.
 */
export function overrideWriter(
  overrides: Overrides,
  opened: HostOverrideRow | null,
) {
  let basis = opened;
  return {
    basis: () => basis,
    async write(
      address: OverrideAddress,
      value: HostOverridePut["value"] | null,
    ): Written {
      try {
        const answer = await overrides.write(
          address,
          value,
          basis?.revision ?? null,
        );
        switch (answer.outcome) {
          case "saved":
            return null;
          case "conflict":
            basis = answer.current;
            return changedBy(null);
          case "forbidden":
            return NO_ACCESS;
          case "host_not_bound":
            return WRITE_FAILED;
        }
      } catch (error) {
        return failureLine(error);
      }
    },
  };
}
