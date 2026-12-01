import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { SettingValue } from "@traycer/protocol/host/environment/settings-proposals";

/**
 * authn's review as the app reaches it: the holds a computer proposed on its
 * own credential, the operation review that lists them, and Apply, which only a
 * person's sign-in may send. Apply answers as `applyHeldEntry` and its route do:
 * 403 without the right to change the environment, 404 for a hold that is gone,
 * 409 `superseded` for a moved hold and `revision_conflict` for a moved item;
 * otherwise the item is written, the hold consumed and the environment's
 * revision moves. While unreachable, nothing answers.
 */

export interface ReviewServiceHold {
  readonly heldId: string;
  readonly revision: number;
  readonly kind: string;
  readonly key: string;
  readonly os: string | null;
  readonly hostId: string;
  readonly sharingGeneration: number | null;
  readonly op: "put" | "delete";
  readonly value: SettingValue | null;
}

export interface ReviewServiceLiveItem {
  readonly revision: number;
  readonly value: SettingValue;
}

export interface ReviewServiceApply {
  readonly userId: string;
  readonly heldId: string;
}

export interface ReviewServiceApplyAttempt extends ReviewServiceApply {
  readonly status: number;
}

export interface ReviewServiceFixture {
  reachable: boolean;
  /** The people who may change this environment's settings. */
  readonly mayChange: Set<string>;
  /** A computer's proposal, held on its own credential. */
  readonly propose: (hold: ReviewServiceHold) => void;
  readonly holds: () => readonly ReviewServiceHold[];
  /** A change made elsewhere, moving the item's revision. */
  readonly writeLive: (
    address: Pick<ReviewServiceHold, "kind" | "key" | "os">,
    value: SettingValue,
  ) => void;
  readonly live: (
    address: Pick<ReviewServiceHold, "kind" | "key" | "os">,
  ) => ReviewServiceLiveItem | null;
  /** Every Apply that wrote, in order. */
  readonly applies: readonly ReviewServiceApply[];
  /** Every Apply that reached the service, with its answer's status. */
  readonly applyAttempts: readonly ReviewServiceApplyAttempt[];
  /** Every request sent to the service, answered or not. */
  readonly requestCount: () => number;
  /** Settles once that many Applies have written. */
  readonly whenApplied: (count: number) => Promise<void>;
  readonly revision: () => number;
  /** A sign-in of `userId`, as `AuthService.environmentCloud()` hands it out. */
  readonly cloudFor: (userId: string) => EnvironmentCloud;
}

function addressKey(
  address: Pick<ReviewServiceHold, "kind" | "key" | "os">,
): string {
  return JSON.stringify([address.kind, address.key, address.os]);
}

function json(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

function readApplyBody(body: unknown): {
  readonly revision: number;
  readonly expectedLiveRevision: number | null;
} {
  if (typeof body !== "object" || body === null) {
    throw new Error("Apply sent no body");
  }
  const revision: unknown = Reflect.get(body, "revision");
  const expected: unknown = Reflect.get(body, "expectedLiveRevision");
  if (typeof revision !== "number") throw new Error("Apply named no revision");
  if (typeof expected !== "number" && expected !== null) {
    throw new Error("Apply named no live revision");
  }
  return { revision, expectedLiveRevision: expected };
}

export function createReviewServiceFixture(
  environmentId: string,
): ReviewServiceFixture {
  const held = new Map<string, ReviewServiceHold>();
  const liveItems = new Map<string, ReviewServiceLiveItem>();
  const applies: ReviewServiceApply[] = [];
  const applyAttempts: ReviewServiceApplyAttempt[] = [];
  const waiters: { readonly count: number; readonly resolve: () => void }[] =
    [];
  let environmentRevision = 1;
  let requests = 0;
  const base = `https://authn.example/api/v3/environments/${environmentId}`;

  const reviewAnswer = (): EnvironmentTransportAnswer =>
    json(200, {
      review:
        held.size === 0
          ? null
          : {
              hosts: [],
              needsYou: [...held.values()].map((hold) => ({
                type: "held",
                heldId: hold.heldId,
                revision: hold.revision,
                kind: hold.kind,
                key: hold.key,
                os: hold.os,
                hostId: hold.hostId,
                sharingGeneration: hold.sharingGeneration,
                hostName: "Build box",
                heldAt: 1,
                live: liveItems.get(addressKey(hold)) ?? null,
                op: hold.op,
                value: hold.value,
              })),
            },
    });

  const apply = (
    userId: string,
    heldId: string,
    body: unknown,
  ): EnvironmentTransportAnswer => {
    const respond = (status: number, body: unknown): EnvironmentTransportAnswer => {
      applyAttempts.push({ userId, heldId, status });
      return json(status, body);
    };
    if (!fixture.mayChange.has(userId)) return respond(403, { code: "forbidden" });
    const hold = held.get(heldId);
    if (hold === undefined) return respond(404, { code: "held_entry_not_found" });
    const sent = readApplyBody(body);
    if (sent.revision !== hold.revision) return respond(409, { code: "superseded" });
    const address = addressKey(hold);
    const current = liveItems.get(address) ?? null;
    if ((current?.revision ?? null) !== sent.expectedLiveRevision) {
      return respond(409, {
        code: "revision_conflict",
        current:
          current === null
            ? null
            : {
                kind: hold.kind,
                key: hold.key,
                os: hold.os,
                value: current.value,
                revision: current.revision,
                updatedAt: 1,
                writtenBy: { source: "item_route", hostId: null, hostName: null },
              },
      });
    }
    held.delete(heldId);
    environmentRevision += 1;
    if (hold.op === "delete" || hold.value === null) {
      liveItems.delete(address);
    } else {
      liveItems.set(address, {
        revision: environmentRevision,
        value: hold.value,
      });
    }
    applies.push({ userId, heldId });
    applyAttempts.push({ userId, heldId, status: 200 });
    for (const waiter of waiters) {
      if (applies.length >= waiter.count) waiter.resolve();
    }
    return json(200, {
      item: null,
      replayed: false,
      revision: environmentRevision,
    });
  };

  const answer = (
    userId: string,
    request: EnvironmentTransportRequest,
  ): EnvironmentTransportAnswer => {
    if (request.url === `${base}/review?include=operation`) {
      return reviewAnswer();
    }
    const applied = /\/review\/held\/([^/]+)\/apply$/.exec(request.url);
    if (
      request.method === "POST" &&
      request.url.startsWith(base) &&
      applied !== null
    ) {
      return apply(userId, decodeURIComponent(applied[1]), request.body);
    }
    return json(404, { code: "not_found" });
  };

  const fixture: ReviewServiceFixture = {
    reachable: true,
    mayChange: new Set(),
    propose: (hold) => {
      for (const [heldId, existing] of held) {
        if (
          addressKey(existing) === addressKey(hold) &&
          existing.hostId === hold.hostId
        ) {
          held.delete(heldId);
        }
      }
      held.set(hold.heldId, hold);
    },
    holds: () => [...held.values()],
    writeLive: (address, value) => {
      environmentRevision += 1;
      liveItems.set(addressKey(address), {
        revision: environmentRevision,
        value,
      });
    },
    live: (address) => liveItems.get(addressKey(address)) ?? null,
    applies,
    applyAttempts,
    requestCount: () => requests,
    whenApplied: (count) => {
      if (applies.length >= count) return Promise.resolve();
      const applied = Promise.withResolvers<void>();
      waiters.push({ count, resolve: applied.resolve });
      return applied.promise;
    },
    revision: () => environmentRevision,
    cloudFor: (userId) => ({
      authnBaseUrl: "https://authn.example/",
      bearer: { kind: "cloud", getBearerToken: () => `bearer-${userId}` },
      onOriginSignIn: () => true,
      transport: (request) => {
        requests += 1;
        return fixture.reachable
          ? Promise.resolve(answer(userId, request))
          : Promise.reject(new TypeError("Failed to fetch"));
      },
    }),
  };
  return fixture;
}
