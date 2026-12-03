import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { SettingValue } from "@traycer/protocol/host/environment/settings-proposals";
import { canonicalSettingValue } from "@traycer/protocol/host/environment/settings-save-mapping";
import {
  settingValueDigest,
  type HeldApplyProposedAs,
} from "@traycer-clients/shared/environment/environment-review";

/**
 * authn's review as the app reaches it, answering as its routes do:
 *
 * - A computer's proposal is held on its own credential, one row per address
 *   and computer (`proposeHeldEntry`): a new row takes the environment's
 *   revision; the same operation, generation and value again changes nothing;
 *   anything else replaces the row under the same id at a revision no earlier
 *   read showed. A proposal's operation id is answered from its record when it
 *   comes again (`answeredUpload`), holding nothing anew, and the review lists
 *   the ids of the proposals holding each change at its revision.
 * - The operation review is read by a member (`read`); anyone else gets 404.
 * - Apply (`applyHeldEntry` and its route) needs a member's sign-in with the
 *   right to change the environment (403 `environment_action_forbidden`
 *   without it, 404 for a non-member), a held id that is a UUID (400), and
 *   answers 404 for a hold that is gone, 200 `replayed` for one this revision
 *   already applied, 409 `superseded` for a moved hold and
 *   `revision_conflict` for a moved item; otherwise it writes the item,
 *   consumes the hold and moves the environment's revision.
 *
 * While unreachable, nothing answers.
 */

export interface ReviewServiceProposal {
  /** The id the computer proposed it under. */
  readonly operationId: string;
  readonly kind: string;
  readonly key: string;
  readonly os: string | null;
  readonly hostId: string;
  readonly sharingGeneration: number | null;
  readonly op: "put" | "delete";
  readonly value: SettingValue | null;
}

export interface ReviewServiceHold extends Omit<
  ReviewServiceProposal,
  "operationId"
> {
  readonly heldId: string;
  readonly revision: number;
  readonly proposalIds: readonly string[];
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
  readonly replayed: boolean;
}

type Address = Pick<ReviewServiceProposal, "kind" | "key" | "os">;

export interface ReviewServiceFixture {
  reachable: boolean;
  /** The environment's members: they read its review. */
  readonly members: Set<string>;
  /** The members with the right to change its settings. */
  readonly mayChange: Set<string>;
  /** A computer's proposal, held on its own credential; null for an id already answered. */
  readonly propose: (
    proposal: ReviewServiceProposal,
  ) => ReviewServiceHold | null;
  readonly discard: (userId: string, heldId: string) => boolean;
  /** Older sign-in services omit proposal IDs from held entries. */
  includeProposalIds: boolean;
  readonly holds: () => readonly ReviewServiceHold[];
  /** A change made elsewhere, moving the item's revision. */
  readonly writeLive: (address: Address, value: SettingValue) => void;
  /** A deletion made elsewhere, moving the item's revision. */
  readonly deleteLive: (address: Address) => void;
  readonly live: (address: Address) => ReviewServiceLiveItem | null;
  /** Every Apply that wrote, in order. */
  readonly applies: readonly ReviewServiceApply[];
  /** Every Apply that reached the service, with its answer. */
  readonly applyAttempts: readonly ReviewServiceApplyAttempt[];
  readonly applyProposals: readonly (HeldApplyProposedAs | null)[];
  /** Every request sent to the service, answered or not. */
  readonly requestCount: () => number;
  /** Settles once that many Applies have written. */
  readonly whenApplied: (count: number) => Promise<void>;
  /** Holds every Apply until it settles; `null` answers at once. */
  applyGate: Promise<void> | null;
  /** Settles once that many Applies have reached the service, gated or not. */
  readonly whenApplyArrives: (count: number) => Promise<void>;
  readonly revision: () => number;
  /** A sign-in of `userId`, as `AuthService.environmentCloud()` hands it out. */
  readonly cloudFor: (userId: string) => EnvironmentCloud;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function addressKey(address: Address): string {
  return JSON.stringify([address.kind, address.key, address.os]);
}

function sameValue(a: SettingValue | null, b: SettingValue | null): boolean {
  return a === null || b === null
    ? a === b
    : canonicalSettingValue(a) === canonicalSettingValue(b);
}

function json(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

/** A refusal as authn's error handler sends it. */
function refusal(
  status: number,
  error: string,
  code: string,
): EnvironmentTransportAnswer {
  return json(status, { statusCode: status, error, code });
}

type ProposedAsRead =
  | { readonly kind: "valid"; readonly value: HeldApplyProposedAs | null }
  | { readonly kind: "invalid" };

interface ReadApplyBody {
  readonly revision: number;
  readonly expectedLiveRevision: number | null;
  readonly proposedAs: HeldApplyProposedAs | null;
}

interface ApplyAttemptInput {
  readonly userId: string;
  readonly heldId: string;
  readonly status: number;
  readonly replayed: boolean;
  readonly answer: EnvironmentTransportAnswer;
}

type ApplyRespond = (
  status: number,
  replayed: boolean,
  answer: EnvironmentTransportAnswer,
) => EnvironmentTransportAnswer;

interface ApplyCurrentHoldInput {
  readonly userId: string;
  readonly heldId: string;
  readonly hold: ReviewServiceHold;
  readonly sent: ReadApplyBody;
  readonly respond: ApplyRespond;
}

function readProposedAs(value: unknown): ProposedAsRead {
  if (value === undefined || value === null) {
    return { kind: "valid", value: null };
  }
  if (typeof value !== "object") return { kind: "invalid" };
  const proposalId: unknown = Reflect.get(value, "proposalId");
  const hostId: unknown = Reflect.get(value, "hostId");
  const sharingGeneration: unknown = Reflect.get(value, "sharingGeneration");
  const kind: unknown = Reflect.get(value, "kind");
  const key: unknown = Reflect.get(value, "key");
  const os: unknown = Reflect.get(value, "os");
  const op: unknown = Reflect.get(value, "op");
  const valueDigest: unknown = Reflect.get(value, "valueDigest");
  if (
    typeof proposalId !== "string" ||
    typeof hostId !== "string" ||
    typeof sharingGeneration !== "number" ||
    typeof kind !== "string" ||
    typeof key !== "string" ||
    (typeof os !== "string" && os !== null) ||
    (op !== "put" && op !== "delete") ||
    (typeof valueDigest !== "string" && valueDigest !== null)
  ) {
    return { kind: "invalid" };
  }
  return {
    kind: "valid",
    value: {
      proposalId,
      hostId,
      sharingGeneration,
      kind,
      key,
      os,
      op,
      valueDigest,
    },
  };
}

function readApplyBody(body: unknown): ReadApplyBody | null {
  if (typeof body !== "object" || body === null) return null;
  const revision: unknown = Reflect.get(body, "revision");
  const expected: unknown = Reflect.get(body, "expectedLiveRevision");
  const proposed: unknown = Reflect.get(body, "proposedAs");
  if (typeof revision !== "number") return null;
  if (typeof expected !== "number" && expected !== null) return null;
  const parsedProposedAs = readProposedAs(proposed);
  if (parsedProposedAs.kind === "invalid") return null;
  return {
    revision,
    expectedLiveRevision: expected,
    proposedAs: parsedProposedAs.value,
  };
}

export function createReviewServiceFixture(
  environmentId: string,
): ReviewServiceFixture {
  const held = new Map<string, ReviewServiceHold>();
  const liveItems = new Map<string, ReviewServiceLiveItem>();
  /** What each consumed hold's Apply answered, by hold id. */
  const consumed = new Map<
    string,
    {
      readonly holdRevision: number;
      readonly answer: Readonly<Record<string, unknown>>;
      readonly proposalIds: readonly string[];
    }
  >();
  const applies: ReviewServiceApply[] = [];
  const applyAttempts: ReviewServiceApplyAttempt[] = [];
  const applyProposals: (HeldApplyProposedAs | null)[] = [];
  const waiters: { readonly count: number; readonly resolve: () => void }[] =
    [];
  const arrivalWaiters: {
    readonly count: number;
    readonly resolve: () => void;
  }[] = [];
  let arrivals = 0;
  let environmentRevision = 1;
  let requests = 0;
  let minted = 0;
  const answeredOperations = new Set<string>();
  const base = `https://authn.example/api/v3/environments/${environmentId}`;

  const itemRow = (
    address: Address,
    item: ReviewServiceLiveItem,
  ): Record<string, unknown> => ({
    kind: address.kind,
    key: address.key,
    os: address.os,
    value: item.value,
    revision: item.revision,
    updatedAt: 1,
    writtenBy: { source: "item_route", hostId: null, hostName: null },
  });

  /** The 409 an Apply of `hold` gets: a moved hold, or a moved live item. */
  const applyConflict = (
    hold: ReviewServiceHold,
    sent: {
      readonly revision: number;
      readonly expectedLiveRevision: number | null;
    },
  ): Record<string, unknown> | null => {
    if (sent.revision !== hold.revision) return { code: "superseded" };
    const current = liveItems.get(addressKey(hold)) ?? null;
    if ((current?.revision ?? null) === sent.expectedLiveRevision) return null;
    return {
      code: "revision_conflict",
      current: current === null ? null : itemRow(hold, current),
    };
  };

  const reviewAnswer = (userId: string): EnvironmentTransportAnswer => {
    if (!fixture.members.has(userId)) {
      return refusal(404, "Not Found", "environment_not_found");
    }
    return json(200, {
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
                ...(fixture.includeProposalIds
                  ? { proposalIds: hold.proposalIds }
                  : {}),
              })),
            },
    });
  };

  const attempted = (input: ApplyAttemptInput): EnvironmentTransportAnswer => {
    applyAttempts.push({
      userId: input.userId,
      heldId: input.heldId,
      status: input.status,
      replayed: input.replayed,
    });
    return input.answer;
  };

  const answerConsumed = (
    heldId: string,
    sent: ReadApplyBody,
    respond: ApplyRespond,
  ): EnvironmentTransportAnswer => {
    const replay = consumed.get(heldId);
    if (
      sent.proposedAs !== null &&
      replay?.proposalIds.includes(sent.proposedAs.proposalId) !== true
    ) {
      return respond(409, false, json(409, { code: "superseded" }));
    }
    if (replay !== undefined && replay.holdRevision === sent.revision) {
      return respond(
        200,
        true,
        json(200, { ...replay.answer, replayed: true }),
      );
    }
    return respond(
      404,
      false,
      refusal(404, "Not Found", "held_entry_not_found"),
    );
  };

  const proposalMatchesHold = async (
    hold: ReviewServiceHold,
    proposedAs: HeldApplyProposedAs | null,
  ): Promise<boolean> => {
    if (proposedAs === null) return true;
    const valueDigest =
      hold.op === "delete" || hold.value === null
        ? null
        : await settingValueDigest(hold.value);
    return (
      hold.proposalIds.includes(proposedAs.proposalId) &&
      proposedAs.hostId === hold.hostId &&
      proposedAs.sharingGeneration === hold.sharingGeneration &&
      proposedAs.kind === hold.kind &&
      proposedAs.key === hold.key &&
      proposedAs.os === hold.os &&
      proposedAs.op === hold.op &&
      proposedAs.valueDigest === valueDigest
    );
  };

  const applyCurrentHold = (
    input: ApplyCurrentHoldInput,
  ): EnvironmentTransportAnswer => {
    const { userId, heldId, hold, sent, respond } = input;
    const refused = applyConflict(hold, sent);
    if (refused !== null) return respond(409, false, json(409, refused));
    const address = addressKey(hold);
    held.delete(heldId);
    environmentRevision += 1;
    let item: Record<string, unknown> | null = null;
    if (hold.op === "delete" || hold.value === null) {
      liveItems.delete(address);
    } else {
      const written = { revision: environmentRevision, value: hold.value };
      liveItems.set(address, written);
      item = itemRow(hold, written);
    }
    const answer = { item, revision: environmentRevision };
    consumed.set(heldId, {
      holdRevision: hold.revision,
      answer,
      proposalIds: hold.proposalIds,
    });
    applies.push({ userId, heldId });
    for (const waiter of waiters) {
      if (applies.length >= waiter.count) waiter.resolve();
    }
    return respond(200, false, json(200, { ...answer, replayed: false }));
  };

  const apply = async (
    userId: string,
    heldId: string,
    body: unknown,
  ): Promise<EnvironmentTransportAnswer> => {
    if (!fixture.members.has(userId)) {
      return refusal(404, "Not Found", "environment_not_found");
    }
    const respond = (
      status: number,
      replayed: boolean,
      answer: EnvironmentTransportAnswer,
    ): EnvironmentTransportAnswer => {
      return attempted({ userId, heldId, status, replayed, answer });
    };
    if (!fixture.mayChange.has(userId)) {
      return respond(
        403,
        false,
        refusal(403, "Forbidden", "environment_action_forbidden"),
      );
    }
    const sent = readApplyBody(body);
    applyProposals.push(sent?.proposedAs ?? null);
    if (!UUID.test(heldId) || sent === null) {
      return respond(400, false, refusal(400, "Bad Request", "bad_request"));
    }
    const hold = held.get(heldId);
    if (hold === undefined) return answerConsumed(heldId, sent, respond);
    if (!(await proposalMatchesHold(hold, sent.proposedAs))) {
      return respond(409, false, json(409, { code: "superseded" }));
    }
    return applyCurrentHold({ userId, heldId, hold, sent, respond });
  };

  const discard = (userId: string, heldId: string): boolean =>
    fixture.members.has(userId) &&
    fixture.mayChange.has(userId) &&
    held.delete(heldId);

  const answer = async (
    userId: string,
    request: EnvironmentTransportRequest,
  ): Promise<EnvironmentTransportAnswer> => {
    if (request.url === `${base}/review?include=operation`) {
      return reviewAnswer(userId);
    }
    const applied = /\/review\/held\/([^/]+)\/apply$/.exec(request.url);
    if (
      request.method === "POST" &&
      request.url.startsWith(base) &&
      applied !== null
    ) {
      arrivals += 1;
      for (const waiter of arrivalWaiters) {
        if (arrivals >= waiter.count) waiter.resolve();
      }
      if (fixture.applyGate !== null) await fixture.applyGate;
      return apply(userId, decodeURIComponent(applied[1]), request.body);
    }
    const discarded = /\/review\/held\/([^/]+)\/discard$/.exec(request.url);
    if (
      request.method === "POST" &&
      request.url.startsWith(base) &&
      discarded !== null
    ) {
      const heldId = decodeURIComponent(discarded[1]);
      return fixture.discard(userId, heldId)
        ? json(200, { discarded: true })
        : refusal(404, "Not Found", "held_entry_not_found");
    }
    return refusal(404, "Not Found", "not_found");
  };

  const fixture: ReviewServiceFixture = {
    reachable: true,
    includeProposalIds: true,
    members: new Set(),
    mayChange: new Set(),
    propose: ({ operationId, ...proposal }) => {
      const answered = `${proposal.hostId}\u0000${operationId}`;
      if (answeredOperations.has(answered)) return null;
      answeredOperations.add(answered);
      const existing = [...held.values()].find(
        (hold) =>
          addressKey(hold) === addressKey(proposal) &&
          hold.hostId === proposal.hostId,
      );
      if (existing === undefined) {
        minted += 1;
        const created: ReviewServiceHold = {
          ...proposal,
          heldId: `00000000-0000-4000-8000-${String(minted).padStart(12, "0")}`,
          revision: environmentRevision,
          proposalIds: [operationId],
        };
        held.set(created.heldId, created);
        return created;
      }
      if (
        existing.op === proposal.op &&
        existing.sharingGeneration === proposal.sharingGeneration &&
        sameValue(existing.value, proposal.value)
      ) {
        const repeated: ReviewServiceHold = {
          ...existing,
          proposalIds: [...existing.proposalIds, operationId],
        };
        held.set(repeated.heldId, repeated);
        return repeated;
      }
      const replaced: ReviewServiceHold = {
        ...proposal,
        heldId: existing.heldId,
        revision: Math.max(existing.revision + 1, environmentRevision),
        proposalIds: [operationId],
      };
      held.set(replaced.heldId, replaced);
      return replaced;
    },
    discard,
    holds: () => [...held.values()],
    writeLive: (address, value) => {
      environmentRevision += 1;
      liveItems.set(addressKey(address), {
        revision: environmentRevision,
        value,
      });
    },
    deleteLive: (address) => {
      environmentRevision += 1;
      liveItems.delete(addressKey(address));
    },
    live: (address) => liveItems.get(addressKey(address)) ?? null,
    applies,
    applyAttempts,
    applyProposals,
    requestCount: () => requests,
    whenApplied: (count) => {
      if (applies.length >= count) return Promise.resolve();
      const applied = Promise.withResolvers<void>();
      waiters.push({ count, resolve: applied.resolve });
      return applied.promise;
    },
    applyGate: null,
    whenApplyArrives: (count) => {
      if (arrivals >= count) return Promise.resolve();
      const arrived = Promise.withResolvers<void>();
      arrivalWaiters.push({ count, resolve: arrived.resolve });
      return arrived.promise;
    },
    revision: () => environmentRevision,
    cloudFor: (userId) => ({
      authnBaseUrl: "https://authn.example/",
      bearer: { kind: "cloud", getBearerToken: () => `bearer-${userId}` },
      onOriginSignIn: () => true,
      transport: (request) => {
        requests += 1;
        return fixture.reachable
          ? answer(userId, request)
          : Promise.reject(new TypeError("Failed to fetch"));
      },
    }),
  };
  return fixture;
}
