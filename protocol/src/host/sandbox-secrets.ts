/**
 * What the app reads and writes about a sandbox's secrets on the broker
 * (authn), with the signed-in user's bearer: the grants summary a sandbox's
 * card shows, the decision on an agent's grant request, the approval and
 * withdrawal of access for one sandbox that needs no stored secret, and a
 * separate Snowflake session approved in the person's own browser.
 *
 * A client holds no secret and no control over one beyond these calls: the
 * values, their bindings and every other change live on the dashboard. No
 * body carries a value or a placeholder; a Snowflake authorization code and
 * PKCE verifier pass through the desktop's memory to the broker only.
 *
 * Read tolerantly, as `sandbox-control.ts` is: the broker ships on its own
 * schedule, so a field it adds is ignored, and the open strings below
 * (`kind`, `protocol`, `source`, a request's `status`) are compared
 * against the lists here and never rejected for being new.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// ─── `GET /api/v3/environments/:environmentId/secrets/hosts/:hostId/grants` ─

/**
 * One destination a granted secret is brokered to. `route` is the id that
 * also names it in the sandbox host's egress events and in
 * `SandboxSummary.routes`, which is how the card puts a destination's
 * readiness and its last refusal beside it.
 */
export interface SandboxGrantRoute {
  readonly route: string;
  readonly destination: string;
  readonly port: number | null;
  /**
   * Why the broker knows this route cannot be used right now, or `null` when
   * it knows of nothing: {@link SANDBOX_ROUTE_UNREADY_CONNECTOR_OFFLINE} while
   * the route's private connector is not answering. Any other word is a
   * reason a newer broker names; the route is still one that cannot be used.
   */
  readonly unready: string | null;
  /**
   * On a Snowflake route, the separate browser session the person approved
   * for this sandbox, or `null` when none is open (or the broker could not
   * ask, or does not report it).
   */
  readonly snowflakeSession: SandboxSnowflakeSession | null;
}

/** A separate Snowflake session approved in the person's own browser. */
export interface SandboxSnowflakeSession {
  /** The Snowflake login the person signed in as, when the account names it. */
  readonly loginName: string | null;
  /** Epoch ms. */
  readonly expiresAt: number;
}

export const sandboxSnowflakeSessionSchema: z.ZodType<SandboxSnowflakeSession> =
  lazySchema(() =>
    z.object({
      loginName: z.string().min(1).nullable().default(null),
      expiresAt: z.number().int().nonnegative(),
    }),
  );

/** The route's private connector is offline. */
export const SANDBOX_ROUTE_UNREADY_CONNECTOR_OFFLINE = "connector_offline";

export const sandboxGrantRouteSchema: z.ZodType<SandboxGrantRoute> = lazySchema(
  () =>
    z.object({
      route: z.string().min(1),
      destination: z.string().min(1),
      port: z.number().int().positive().nullable().default(null),
      unready: z.string().min(1).nullable().default(null),
      snowflakeSession: sandboxSnowflakeSessionSchema.nullable().default(null),
    }),
);

/**
 * One secret a sandbox may use. `routes` names the destinations it is
 * brokered to, as the broker reports them. `connectorName` is set when those
 * destinations sit behind a private connector.
 */
export interface SandboxGrant {
  readonly secretName: string;
  readonly kind: string;
  readonly protocol: string;
  /** `default`, `inherited` or `approved`: why this sandbox has it. */
  readonly source: string;
  readonly connectorName: string | null;
  readonly routes: readonly SandboxGrantRoute[];
  /**
   * The secret's latest rotation as this sandbox sees it, or `null` when its
   * value has never been replaced (or the broker does not report it here).
   */
  readonly rotation: SandboxGrantRotation | null;
}

/**
 * One evidence entry of a class's `rotation_ack` receipt. `kind` is read as a
 * string (known: `session_closed`, `cache_cleared`, `probe_refused`), so an
 * evidence kind newer than this build still parses; only a known kind is
 * proof. `count` is null where the rotation wire allows it.
 */
export interface SandboxGrantRotationEvidence {
  readonly kind: string;
  readonly count: number | null;
}

/**
 * One worker class serving this sandbox's routes for the secret, and what it
 * proved. `status` is read as a string (known: `acknowledged`, `missing`,
 * `contained_by_expiry`).
 */
export interface SandboxGrantRotationClass {
  readonly workerClass: string;
  readonly status: string;
  readonly evidence: readonly SandboxGrantRotationEvidence[] | null;
}

/**
 * A grant's rotation: `state` read as a string (known: `accepted`,
 * `enforcing`, `enforced`, `failed`) and the classes that owe or wrote an
 * acknowledgement for this sandbox.
 */
export interface SandboxGrantRotation {
  readonly state: string;
  readonly classes: readonly SandboxGrantRotationClass[];
}

export const sandboxGrantRotationSchema: z.ZodType<SandboxGrantRotation> =
  lazySchema(() =>
    z.object({
      state: z.string().min(1),
      classes: z
        .array(
          z.object({
            workerClass: z.string().min(1),
            status: z.string().min(1),
            evidence: z
              .array(
                z.object({
                  kind: z.string().min(1),
                  count: z.number().int().nonnegative().nullable(),
                }),
              )
              .nullable(),
          }),
        )
        .default([]),
    }),
  );

export const sandboxGrantSchema: z.ZodType<SandboxGrant> = lazySchema(() =>
  z.object({
    secretName: z.string().min(1),
    kind: z.string(),
    protocol: z.string(),
    source: z.string(),
    connectorName: z.string().nullable().default(null),
    routes: z.array(sandboxGrantRouteSchema).default([]),
    rotation: sandboxGrantRotationSchema.nullable().default(null),
  }),
);

export interface SandboxGitHubInstallation {
  readonly account: string;
  /** `all` or `selected`. */
  readonly repositorySelection: string;
}

/** What git on the sandbox can reach through the Traycer GitHub App. */
export interface SandboxGitHubAccess {
  /** Whether the user's GitHub identity is linked at all. */
  readonly linked: boolean;
  readonly installations: readonly SandboxGitHubInstallation[];
}

export const sandboxGitHubAccessSchema: z.ZodType<SandboxGitHubAccess> =
  lazySchema(() =>
    z.object({
      linked: z.boolean(),
      installations: z
        .array(
          z.object({
            account: z.string(),
            repositorySelection: z.string(),
          }),
        )
        .default([]),
    }),
  );

/**
 * Access approved for this one sandbox that is not a stored secret: today an
 * Azure storage endpoint the sandbox reaches with the person's own key
 * (`access` known: {@link SANDBOX_ACCESS_AZURE_INDEPENDENT}). `id` is the
 * request it was approved on, and what a withdrawal is posted against.
 */
export interface SandboxIndependentAccess {
  readonly id: string;
  readonly access: string;
  readonly destination: string | null;
  readonly account: string | null;
  /** Epoch ms. */
  readonly approvedAt: number;
  /** Epoch ms, or `null` while it lasts until withdrawn. */
  readonly expiresAt: number | null;
}

export const sandboxIndependentAccessSchema: z.ZodType<SandboxIndependentAccess> =
  lazySchema(() =>
    z.object({
      id: z.string().min(1),
      access: z.string().min(1),
      destination: z.string().min(1).nullable().default(null),
      account: z.string().min(1).nullable().default(null),
      approvedAt: z.number().int().nonnegative(),
      expiresAt: z.number().int().nonnegative().nullable().default(null),
    }),
  );

export interface SandboxGrantsSummary {
  /** The grant set's version; moves on every grant change. */
  readonly version: number;
  readonly grants: readonly SandboxGrant[];
  /** `null` from a broker that does not report GitHub access here. */
  readonly github: SandboxGitHubAccess | null;
  /**
   * What this broker serves beyond the summary (known:
   * {@link SANDBOX_CAPABILITY_SNOWFLAKE_BROWSER_SESSION}); empty from an
   * older broker, which hides the actions that need them.
   */
  readonly capabilities: readonly string[];
  readonly independentAccess: readonly SandboxIndependentAccess[];
}

export const sandboxGrantsSummarySchema: z.ZodType<SandboxGrantsSummary> =
  lazySchema(() =>
    z.object({
      version: z.number(),
      grants: z.array(sandboxGrantSchema),
      github: sandboxGitHubAccessSchema.nullable().default(null),
      capabilities: z.array(z.string()).default([]),
      independentAccess: z.array(sandboxIndependentAccessSchema).default([]),
    }),
  );

/** The broker serves `snowflake-sessions/{authorize,redeem,end}`. */
export const SANDBOX_CAPABILITY_SNOWFLAKE_BROWSER_SESSION =
  "snowflake_browser_session";

// ─── `POST /api/v3/environments/:environmentId/secrets/requests/:id/decide` ─

/**
 * The three answers to an agent's grant request:
 *
 *  - `approve`: this sandbox gets the secret for its lifetime.
 *  - `approve_default`: that, and every future sandbox gets it by default.
 *  - `decline`: nothing is granted and the agent is told.
 */
export const SECRET_REQUEST_DECISIONS = [
  "approve",
  "approve_default",
  "decline",
] as const;
export type SecretRequestDecision = (typeof SECRET_REQUEST_DECISIONS)[number];

/** A grant request's states; `pending` until decided or expired (24 h). */
export const SECRET_REQUEST_STATUSES = [
  "pending",
  "approved",
  "approved_default",
  "declined",
  "expired",
] as const;
export type SecretRequestStatus = (typeof SECRET_REQUEST_STATUSES)[number];

/** The status each decision leaves a request in. */
export const SECRET_REQUEST_STATUS_OF_DECISION: Record<
  SecretRequestDecision,
  SecretRequestStatus
> = {
  approve: "approved",
  approve_default: "approved_default",
  decline: "declined",
};

/**
 * The `409` code for a request that names only a destination: there is no
 * secret to grant until the user stores one on the dashboard.
 */
export const SECRET_REQUEST_CODE_SECRET_REQUIRED = "secret_required";

/**
 * The body of a `200` (the request now stands at `status`; repeating the same
 * decision answers the same) and of a `409` (the request stands at `status`
 * and this decision did not change it: it was decided otherwise, it expired,
 * or `code` says what is missing).
 */
export interface SecretRequestDecideBody {
  readonly status: string;
  readonly code: string | null;
  /**
   * The display name of the person whose answer settled the request, or
   * `null` (an expired request, or a broker that does not report it). On a
   * team request it lets every other admin read who answered.
   */
  readonly decidedBy: string | null;
}

export const secretRequestDecideBodySchema: z.ZodType<SecretRequestDecideBody> =
  lazySchema(() =>
    z.object({
      status: z.string().min(1),
      code: z.string().nullable().default(null),
      decidedBy: z.string().min(1).nullable().default(null),
    }),
  );

// ─── Access approved for one sandbox without a stored secret ────────────────

/**
 * A grant request's `access` for Azure storage the sandbox reaches with the
 * person's own key: approved and verified for that sandbox on its own, with
 * no extra key, and Azure charges the storage account as before.
 */
export const SANDBOX_ACCESS_AZURE_INDEPENDENT = "azure_independent";

/**
 * The `409` code `sandbox-access/requests/:id/decide` answers an approval
 * with when Azure could not verify the person's key for that storage
 * account: nothing was approved and the request stays `pending`, so the
 * person can approve again.
 */
export const SANDBOX_ACCESS_CODE_VERIFY_FAILED = "verify_failed";

/**
 * The `409` code the secrets decide route answers when asked to approve an
 * access request: only `sandbox-access/requests/:id/decide` approves one.
 */
export const SECRET_REQUEST_CODE_SANDBOX_ACCESS_ROUTE_REQUIRED =
  "sandbox_access_route_required";

/** An access request is approved for its one sandbox, or declined. */
export const SANDBOX_ACCESS_DECISIONS = ["approve", "decline"] as const;
export type SandboxAccessDecision = (typeof SANDBOX_ACCESS_DECISIONS)[number];

/**
 * `POST .../sandbox-access/:accessId/revoke` `200` body. A repeat answers the
 * same.
 */
export interface SandboxAccessRevokeBody {
  readonly status: string;
}

export const sandboxAccessRevokeBodySchema: z.ZodType<SandboxAccessRevokeBody> =
  lazySchema(() => z.object({ status: z.string().min(1) }));

// ─── `.../secrets/hosts/:hostId/snowflake-sessions/*` ───────────────────────

/**
 * `authorize` `200`: a single-use authorization for one Snowflake route of
 * one sandbox. The client opens the person's own browser at `authorizeUrl`
 * (only when it is `https:` on `accountHost`) with its own PKCE verifier,
 * state and loopback redirect.
 */
export interface SnowflakeSessionAuthorization {
  readonly id: string;
  readonly accountHost: string;
  readonly authorizeUrl: string;
  readonly clientId: string;
  /** Epoch ms. */
  readonly expiresAt: number;
}

export const snowflakeSessionAuthorizeBodySchema: z.ZodType<{
  readonly authorization: SnowflakeSessionAuthorization;
}> = lazySchema(() =>
  z.object({
    authorization: z.object({
      id: z.string().min(1).max(1024),
      accountHost: z.string().min(1),
      authorizeUrl: z.string().min(1),
      clientId: z.string().min(1),
      expiresAt: z.number().int().nonnegative(),
    }),
  }),
);

/** `redeem` `200`: the session now open for the route. */
export interface SnowflakeSessionOpened {
  readonly route: string;
  readonly accountHost: string;
  readonly loginName: string | null;
  /** Epoch ms. */
  readonly expiresAt: number;
}

export const snowflakeSessionRedeemBodySchema: z.ZodType<{
  readonly session: SnowflakeSessionOpened;
}> = lazySchema(() =>
  z.object({
    session: z.object({
      route: z.string().min(1),
      accountHost: z.string().min(1),
      loginName: z.string().min(1).nullable().default(null),
      expiresAt: z.number().int().nonnegative(),
    }),
  }),
);

/** `end` `200`: whether a session was open. */
export const snowflakeSessionEndBodySchema: z.ZodType<{
  readonly ended: boolean;
}> = lazySchema(() => z.object({ ended: z.boolean() }));

/** A refusal body on these routes: `{ code }`. */
export const sandboxSecretsRefusalBodySchema: z.ZodType<{
  readonly code: string | null;
}> = lazySchema(() =>
  z.object({ code: z.string().min(1).nullable().default(null) }),
);

/**
 * The sign-in a connector in the sandbox uses for an approved session:
 * `authenticator=OAUTH` with this token, against the same account host.
 */
export const SNOWFLAKE_BROWSER_SESSION_TOKEN = "traycer-browser-session";
