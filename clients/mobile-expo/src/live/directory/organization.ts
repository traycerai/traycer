import type { HistoryFacets } from "@/hooks/home/use-history-query";
import type { OrganizationCommandAction } from "@/hooks/organization/organization-context";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query/query";
import { replaceEqualDeep } from "@tanstack/react-query";
import {
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import { sameFields } from "../remember";
import { afterCurrent } from "./after-current";
import { facetsOf } from "./history/items";
import { keptRead } from "./kept-read";
import { commandError, sendCommand } from "./organization/command";
import { onHistoryChange, organizationView } from "./organization/view";
import { createPlane, perHome, type Readable } from "./plane";
import { accountPeer, call } from "./rpc";

export interface Organization {
  /** Whether labels can be changed through this computer now. */
  readonly supported: boolean;
  /**
   * Whether the computer is new enough to change labels. Null until it has
   * said, which is no reason to ask for an update.
   */
  readonly hostSupport: boolean | null;
  readonly userId: string;
  /** Null until it is read. It stays through a dropped connection. */
  readonly catalog: readonly LabelDefinition[] | null;
  /** The labels of the tasks being watched. */
  readonly taskLabels: OrganizationView["taskLabels"];
}

export interface OrganizationFeed extends Readable<Organization> {
  /** Keeps these tasks' labels in `taskLabels` until the returned release. */
  watchTasks(taskIds: readonly string[]): () => void;
  /** Settles once the edit is accepted. */
  command(action: OrganizationCommandAction): Promise<void>;
}

const NO_LABELS: Organization["taskLabels"] = {};

/** The person's labels and the way to change them, live. */
export const organizationOf = perHome<OrganizationFeed>((remote, computer) => {
  const view = organizationView(computer);

  function read(): Organization {
    const peer = accountPeer(computer, "organization.command");
    const hostSupport =
      getNegotiatedHostMethods(peer.hostId)?.has("organization.command") ??
      null;
    const held = view.get();
    return {
      supported: hostSupport === true && !remote.signal.aborted,
      hostSupport,
      userId: remote.userId,
      catalog: held?.catalog ?? null,
      taskLabels: held?.taskLabels ?? NO_LABELS,
    };
  }

  function update(): void {
    const next = read();
    if (!sameFields(plane.get(), next)) plane.set(next);
  }

  const plane = createPlane<Organization>(read(), () => {
    const stops = [
      view.subscribe(update),
      subscribeNegotiatedManifests(update),
    ];
    update();
    return () => {
      for (const stop of stops) stop();
    };
  });

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    watchTasks: view.watchTasks,
    command: (action) =>
      sendCommand(computer, globalThis.crypto.randomUUID(), action).catch(
        (error: unknown) => {
          throw commandError(error);
        },
      ),
  };
});

export interface AccountFacets {
  readonly facets: HistoryFacets | null;
  /** Every label on a listed task, those other people put there included. */
  readonly labelNames: readonly string[];
  readonly failed: boolean;
}

const NO_FACETS: AccountFacets = {
  facets: null,
  labelNames: [],
  failed: false,
};

const HISTORY = "organization.history";
const FACETS_FRESH_MS = 30_000;

/**
 * What the account's whole history can be filtered by, with counts that hold
 * still while filters change.
 */
export const historyFacets = perHome<Readable<AccountFacets>>(
  (remote, computer) => {
    const reads = keptRead(remote, HISTORY, FACETS_FRESH_MS, async (signal) => {
      const held = plane.get();
      try {
        const page = await call(
          accountPeer(computer, HISTORY),
          HISTORY,
          { ...LIST_CLOUD_TASKS_REQUEST, limit: 1, filters: null },
          signal,
        );
        plane.set(
          replaceEqualDeep(held, {
            facets: facetsOf(page.facets),
            labelNames: page.organizationFacets?.labelNames ?? [],
            failed: false,
          }),
        );
      } catch (error) {
        if (!signal.aborted && !held.failed)
          plane.set({ ...held, failed: true });
        throw error;
      }
    });
    const plane = createPlane<AccountFacets>(NO_FACETS, () => {
      const stops = [
        reads.watch(),
        onHistoryChange(computer, afterCurrent(reads.run)),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    });
    return plane;
  },
);
