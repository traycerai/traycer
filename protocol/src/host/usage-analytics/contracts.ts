import {
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
  type DowngradeResult,
} from "@traycer/protocol/framework/index";
import {
  hostSandboxResourcesRequestSchema,
  hostSandboxResourcesResponseSchema,
  hostSandboxUsageSummaryRequestSchema,
  hostSandboxUsageSummaryRequestSchemaV20,
  hostSandboxUsageSummaryResponseSchema,
  hostSandboxUsageSummaryResponseSchemaV20,
  hostSandboxUsageSummaryResponseSchemaV21,
  hostUsageSummaryRequestSchema,
  hostUsageSummaryRequestSchemaV10,
  hostUsageSummaryRequestSchemaV30,
  hostUsageSummaryRequestSchemaV40,
  hostUsageSummaryResponseSchemaV10,
  hostUsageSummaryResponseSchemaV41,
  type HostUsageSummaryRequestV30,
  type HostUsageSummaryResponse,
  type HostUsageSummaryResponseV10,
} from "@traycer/protocol/host/usage-analytics/schemas";

/**
 * `host.usage.summary` - the usage analytics read path (see the
 * replication-and-read-path artifact). Off `RELEASED_FLOOR_METHOD_NAMES`
 * because it is OPTIONAL, not because it is new: `@1.0` is RELEASED and
 * frozen (it is in `released-baseline-surface.json` under `optionalUnary`).
 * This comment said "brand-new, unreleased" until `@2.0`; the sentence was
 * true when written and silently became a licence to edit a shipped line.
 * Check the baseline before believing any such claim, including this one.
 * Registered in
 * `registry.ts` with `degrade: { kind: "unsupported" }` like
 * `snapshots.getLocalStorageSize` above it. A host that predates this
 * capability simply lacks the method; the client feature-detects at
 * handshake and hides the usage surface rather than treating the miss as a
 * fatal mismatch.
 */
export const hostUsageSummaryV10 = defineRpcContract({
  method: "host.usage.summary",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostUsageSummaryRequestSchemaV10,
  responseSchema: hostUsageSummaryResponseSchemaV10,
});

/**
 * `host.usage.summary@2.0` - the `plane: "local-only"` request selector.
 *
 * A MAJOR, not a minor, and the reason is mechanical rather than a judgement
 * call: `@1.0`'s request is `.strict()`, so an older peer REJECTS an unknown
 * key instead of stripping it. The versioned-RPC additivity gate refuses the
 * minor outright with "adds field 'plane' to a strict object (an older strict
 * schema rejects the extra key instead of stripping it)" - the growth is not
 * compat-safe within a line, and no amount of host-side gating makes it so,
 * because the rejection happens in the OLD peer's parser.
 *
 * What the selector buys: `servedBy` says which reader answered, and on
 * `@1.0` the host always chose by making the cloud call. The cloud plane is
 * the only plane a cloud-authorized session gets, so no refusal routes to the
 * local reader; for a session holding no cloud verdict every refusal,
 * including the expired bearer that cohort has, is a retriable 503. So it
 * gets no usage panel while sitting on facts its own host recorded locally.
 *
 * Only the CLIENT can tell "my verdict was withdrawn" from "my credential
 * blipped", which is why this is a request field rather than a host-side
 * fallback: serving local on any missing credential would silently answer a
 * signed-in user's blip with this machine's numbers alone.
 *
 * The response is unchanged from `@1.0`. `servedBy: "local"` is already a
 * released value, so nothing downstream of the read learns a new shape.
 */
export const hostUsageSummaryV20 = defineRpcContract({
  method: "host.usage.summary",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: hostUsageSummaryRequestSchema,
  responseSchema: hostUsageSummaryResponseSchemaV10,
});

export const hostUsageSummaryUpgradeV10ToV20 = defineUpgradePath<
  typeof hostUsageSummaryV10,
  typeof hostUsageSummaryV20
>({
  from: hostUsageSummaryV10.schemaVersion,
  to: hostUsageSummaryV20.schemaVersion,
  // No synthesized `plane`. A `@1.0` caller asked the host to choose, and
  // forcing the local reader here would answer a cloud-entitled session from
  // this machine's facts alone - a silently smaller number, with no error.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `@2.0` -> `@1.0`. REFUSES a request carrying the selector rather than
 * dropping it, the same shape and for the same reason as
 * `hostNotificationsListDowngradeV22ToV10`.
 *
 * Silently dropping `plane` would restore the cloud round trip on a bearer the
 * caller has just told us not to spend - the precise thing the field exists to
 * prevent - and the response would come back looking exactly like a normal
 * answer. A short-circuit the caller can see beats a plausible answer it
 * cannot distinguish from the real one. A caller that has NOT asked for the
 * selector downgrades cleanly, so a `@2.0` client keeps working against a
 * `@1.0` host for every request it could already express.
 */
export const hostUsageSummaryDowngradeV20ToV10 = defineDowngradePath<
  typeof hostUsageSummaryV20,
  typeof hostUsageSummaryV10
>({
  from: hostUsageSummaryV20.schemaVersion,
  to: hostUsageSummaryV10.schemaVersion,
  downgradeRequest: (request) => {
    if (request.plane !== undefined) {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The local-only usage plane selector has no representation in host.usage.summary@1.0",
        },
      };
    }
    const { plane: _plane, ...rest } = request;
    return { ok: true, value: rest };
  },
  downgradeResponse: (response) => ({ ok: true, value: response }),
});

/**
 * `host.usage.summary@3.0` - the `owner` scope. Usage belongs to an
 * environment (every member reads it) or, for a computer in no environment,
 * to the person alone, so a read says whose usage it wants. The response is
 * unchanged.
 *
 * A MAJOR because the request is `.strict()`: see `@2.0` above.
 */
export const hostUsageSummaryV30 = defineRpcContract({
  method: "host.usage.summary",
  schemaVersion: { major: 3, minor: 0 } as const,
  requestSchema: hostUsageSummaryRequestSchemaV30,
  responseSchema: hostUsageSummaryResponseSchemaV10,
});

/**
 * `@2.0` -> `@3.0`. A `@2.0` caller read its own usage: an account-wide read
 * becomes `{ kind: "none" }`, the caller's own facts outside any
 * environment, and a read scoped by epic or chat becomes `null`, every owner
 * the caller can read there. Neither widens past what the caller may read;
 * the account-wide one omits environment usage, which a `@2.0` caller has
 * no way to ask for.
 */
export const hostUsageSummaryUpgradeV20ToV30 = defineUpgradePath<
  typeof hostUsageSummaryV20,
  typeof hostUsageSummaryV30
>({
  from: hostUsageSummaryV20.schemaVersion,
  to: hostUsageSummaryV30.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    owner:
      request.epicId === null && (request.chatId ?? null) === null
        ? { kind: "none" }
        : null,
  }),
  upgradeResponse: (response) => response,
});

/**
 * `@3.0` -> `@2.0`. REFUSES a request naming an environment: an older host
 * keeps every fact under a person, so it would answer with the caller's own
 * usage under the environment's name. `none` and `null` drop cleanly, since
 * the older host's answer, the caller's own usage, is what they ask for on
 * a host that predates environments.
 */
export const hostUsageSummaryDowngradeV30ToV20 = defineDowngradePath<
  typeof hostUsageSummaryV30,
  typeof hostUsageSummaryV20
>({
  from: hostUsageSummaryV30.schemaVersion,
  to: hostUsageSummaryV20.schemaVersion,
  downgradeRequest: (request) => {
    const refusal = refuseEnvironmentOwner(request, "2.0");
    if (refusal !== null) return refusal;
    const { owner: _owner, ...rest } = request;
    return { ok: true, value: rest };
  },
  downgradeResponse: (response) => ({ ok: true, value: response }),
});

/** `@3.0` -> `@1.0`: the `3 -> 2` refusal, then the `2 -> 1` one for `plane`. */
export const hostUsageSummaryDowngradeV30ToV10 = defineDowngradePath<
  typeof hostUsageSummaryV30,
  typeof hostUsageSummaryV10
>({
  from: hostUsageSummaryV30.schemaVersion,
  to: hostUsageSummaryV10.schemaVersion,
  downgradeRequest: (request) => {
    const refusal = refuseEnvironmentOwner(request, "1.0");
    if (refusal !== null) return refusal;
    const { owner: _owner, ...rest } = request;
    return hostUsageSummaryDowngradeV20ToV10.downgradeRequest(rest);
  },
  downgradeResponse: (response) => ({ ok: true, value: response }),
});

function refuseEnvironmentOwner(
  request: HostUsageSummaryRequestV30,
  target: "1.0" | "2.0",
): DowngradeResult<never> | null {
  if (request.owner?.kind !== "environment") return null;
  return {
    ok: false,
    error: {
      code: "DOWNGRADE_UNSUPPORTED",
      message: `An environment's usage has no representation in host.usage.summary@${target}`,
    },
  };
}

export const hostUsageSummaryV40 = defineRpcContract({
  method: "host.usage.summary",
  schemaVersion: { major: 4, minor: 0 } as const,
  requestSchema: hostUsageSummaryRequestSchemaV40,
  responseSchema: hostUsageSummaryResponseSchemaV10,
});

export const hostUsageSummaryUpgradeV30ToV40 = defineUpgradePath<
  typeof hostUsageSummaryV30,
  typeof hostUsageSummaryV40
>({
  from: hostUsageSummaryV30.schemaVersion,
  to: hostUsageSummaryV40.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `host.usage.summary@4.1` - a task-scoped summary's `chatBuckets` say what
 * each chat is, with a worker's usage counted into its bot or thread. The
 * request is unchanged.
 */
export const hostUsageSummaryV41 = defineRpcContract({
  method: "host.usage.summary",
  schemaVersion: { major: 4, minor: 1 } as const,
  requestSchema: hostUsageSummaryRequestSchemaV40,
  responseSchema: hostUsageSummaryResponseSchemaV41,
});

export const hostUsageSummaryUpgradeV40ToV41 = defineUpgradePath<
  typeof hostUsageSummaryV40,
  typeof hostUsageSummaryV41
>({
  from: hostUsageSummaryV40.schemaVersion,
  to: hostUsageSummaryV41.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

function dropChatLineage(
  response: HostUsageSummaryResponse,
): DowngradeResult<HostUsageSummaryResponseV10> {
  return {
    ok: true,
    value: {
      ...response,
      summary: {
        ...response.summary,
        chatBuckets: response.summary.chatBuckets.map(
          ({ lineage: _lineage, ...bucket }) => bucket,
        ),
      },
    },
  };
}

export const hostUsageSummaryDowngradeV41ToV30 = defineDowngradePath<
  typeof hostUsageSummaryV41,
  typeof hostUsageSummaryV30
>({
  from: hostUsageSummaryV41.schemaVersion,
  to: hostUsageSummaryV30.schemaVersion,
  downgradeRequest: (request) => {
    const owner = request.owner;
    if (owner?.kind === "mine") {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message: "Combined personal usage requires host.usage.summary@4.0",
        },
      };
    }
    return { ok: true, value: { ...request, owner } };
  },
  downgradeResponse: dropChatLineage,
});

export const hostUsageSummaryDowngradeV41ToV20 = defineDowngradePath<
  typeof hostUsageSummaryV41,
  typeof hostUsageSummaryV20
>({
  from: hostUsageSummaryV41.schemaVersion,
  to: hostUsageSummaryV20.schemaVersion,
  downgradeRequest: (request) => {
    const older = hostUsageSummaryDowngradeV41ToV30.downgradeRequest(request);
    return older.ok
      ? hostUsageSummaryDowngradeV30ToV20.downgradeRequest(older.value)
      : older;
  },
  downgradeResponse: dropChatLineage,
});

export const hostUsageSummaryDowngradeV41ToV10 = defineDowngradePath<
  typeof hostUsageSummaryV41,
  typeof hostUsageSummaryV10
>({
  from: hostUsageSummaryV41.schemaVersion,
  to: hostUsageSummaryV10.schemaVersion,
  downgradeRequest: (request) => {
    const older = hostUsageSummaryDowngradeV41ToV20.downgradeRequest(request);
    return older.ok
      ? hostUsageSummaryDowngradeV20ToV10.downgradeRequest(older.value)
      : older;
  },
  downgradeResponse: dropChatLineage,
});

export const hostSandboxUsageSummaryV10 = defineRpcContract({
  method: "host.usage.sandboxSummary",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostSandboxUsageSummaryRequestSchema,
  responseSchema: hostSandboxUsageSummaryResponseSchema,
});

/**
 * `host.usage.sandboxSummary@2.0`: a page sorted by charge or by time awake
 * with daily totals across every charged sandbox, plus single-sandbox reads on
 * an account scope. A MAJOR because the request is `.strict()`.
 */
export const hostSandboxUsageSummaryV20 = defineRpcContract({
  method: "host.usage.sandboxSummary",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: hostSandboxUsageSummaryRequestSchemaV20,
  responseSchema: hostSandboxUsageSummaryResponseSchemaV20,
});

/** A `@1.0` page is by charge and carries no daily totals. */
export const hostSandboxUsageSummaryUpgradeV10ToV20 = defineUpgradePath<
  typeof hostSandboxUsageSummaryV10,
  typeof hostSandboxUsageSummaryV20
>({
  from: hostSandboxUsageSummaryV10.schemaVersion,
  to: hostSandboxUsageSummaryV20.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    page: request.page === null ? null : { ...request.page, sortBy: "charge" },
  }),
  upgradeResponse: (response) => ({
    ...response,
    totals: response.totals === null ? null : { ...response.totals, days: [] },
    sortedBy: response.totals === null ? null : "charge",
  }),
});

/**
 * `host.usage.sandboxSummary@2.1`: each sandbox row carries its name. The
 * request is unchanged. 2.0.0 released `@2.0` without it.
 */
export const hostSandboxUsageSummaryV21 = defineRpcContract({
  method: "host.usage.sandboxSummary",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: hostSandboxUsageSummaryRequestSchemaV20,
  responseSchema: hostSandboxUsageSummaryResponseSchemaV21,
});

export const hostSandboxUsageSummaryUpgradeV20ToV21 = defineUpgradePath<
  typeof hostSandboxUsageSummaryV20,
  typeof hostSandboxUsageSummaryV21
>({
  from: hostSandboxUsageSummaryV20.schemaVersion,
  to: hostSandboxUsageSummaryV21.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    sandboxes: response.sandboxes.map((row) => ({ ...row, label: null })),
  }),
});

/**
 * `@2.1` -> `@1.0`. REFUSES a page by time awake (a `@1.0` host would answer
 * by charge under the other order's name) and an account-scoped read of one
 * sandbox (accepted only for a task in `@1.0`).
 */
export const hostSandboxUsageSummaryDowngradeV21ToV10 = defineDowngradePath<
  typeof hostSandboxUsageSummaryV21,
  typeof hostSandboxUsageSummaryV10
>({
  from: hostSandboxUsageSummaryV21.schemaVersion,
  to: hostSandboxUsageSummaryV10.schemaVersion,
  downgradeRequest: (request) => {
    if (request.page === null) {
      if (request.epicId === null && request.sandboxId !== null) {
        return {
          ok: false,
          error: {
            code: "DOWNGRADE_UNSUPPORTED",
            message:
              "host.usage.sandboxSummary@1.0 reads one sandbox only within a task",
          },
        };
      }
      return { ok: true, value: { ...request, page: null } };
    }
    const { sortBy, ...page } = request.page;
    if (sortBy !== "charge") {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "host.usage.sandboxSummary@1.0 pages sandboxes by charge only",
        },
      };
    }
    return { ok: true, value: { ...request, page } };
  },
  downgradeResponse: (response) => {
    const { sortedBy: _sortedBy, totals, sandboxes, ...rest } = response;
    return {
      ok: true,
      value: {
        ...rest,
        totals:
          totals === null
            ? null
            : {
                settledAmountMc: totals.settledAmountMc,
                sandboxCount: totals.sandboxCount,
              },
        sandboxes: sandboxes.map(({ label: _label, ...row }) => row),
      },
    };
  },
});

export const hostSandboxResourcesV10 = defineRpcContract({
  method: "host.usage.sandboxResources",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostSandboxResourcesRequestSchema,
  responseSchema: hostSandboxResourcesResponseSchema,
});
