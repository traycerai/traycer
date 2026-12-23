/**
 * What the app reads and writes about a sandbox's secrets on the broker
 * (authn), with the signed-in user's bearer: the grants summary a sandbox's
 * card shows.
 *
 * A client holds no secret and no control over one beyond this call: the
 * values, their bindings and every other change live on the dashboard. The
 * body carries no value, no placeholder and no id beyond a name.
 *
 * Read tolerantly, as `sandbox-control.ts` is: the broker ships on its own
 * schedule, so a field it adds is ignored, and the open strings below
 * (`kind`, `protocol`, `source`) are compared
 * against the lists here and never rejected for being new.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// Scoped to the authorized host and environment. Never carry policy content
// or a raw host identifier in the diagnostic stream.
export const sandboxPolicyTargetSchema = lazySchema(() =>
  z.strictObject({
    policyRevision: z.number().int().min(0).max(2147483646),
    bindingGeneration: z.number().int().min(0).max(2147483647),
    sharingGeneration: z.number().int().min(0).max(2147483647),
    registrationGen: z.number().int().positive().max(2147483647),
  }),
);
export type SandboxPolicyTarget = z.infer<typeof sandboxPolicyTargetSchema>;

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
}

/** The route's private connector is offline. */
export const SANDBOX_ROUTE_UNREADY_CONNECTOR_OFFLINE = "connector_offline";

export const sandboxGrantRouteSchema: z.ZodType<SandboxGrantRoute> = lazySchema(
  () =>
    z.object({
      route: z.string().min(1),
      destination: z.string().min(1),
      port: z.number().int().positive().nullable().default(null),
      unready: z.string().min(1).nullable().default(null),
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
  /** Authorized owner/repository names. Absent on older hosts. */
  readonly repositories?: readonly string[] | undefined;
}

/** What git on the sandbox can reach through the Traycer GitHub App. */
export interface SandboxGitHubAccess {
  /** Absent on older hosts that report only the viewer’s installations. */
  readonly reach?: "available" | "no_grant" | "unknown" | undefined;
  /** Whether the user's GitHub identity is linked at all. */
  readonly linked: boolean;
  readonly installations: readonly SandboxGitHubInstallation[];
}

export const sandboxGitHubAccessSchema: z.ZodType<SandboxGitHubAccess> =
  lazySchema(() =>
    z.object({
      linked: z.boolean(),
      reach: z
        .enum(["available", "no_grant", "unknown"])
        .catch("unknown")
        .optional(),
      installations: z
        .array(
          z.object({
            account: z.string(),
            repositorySelection: z.string(),
            repositories: z.array(z.string().min(1)).optional(),
          }),
        )
        .default([]),
    }),
  );

export interface SandboxGrantsSummary {
  readonly policyTarget?: SandboxPolicyTarget | undefined;
  /** The grant set's version; moves on every grant change. */
  readonly version: number;
  readonly grants: readonly SandboxGrant[];
  /** `null` from a broker that does not report GitHub access here. */
  readonly github: SandboxGitHubAccess | null;
}

export const sandboxGrantsSummarySchema: z.ZodType<SandboxGrantsSummary> =
  lazySchema(() =>
    z.object({
      version: z.number(),
      policyTarget: sandboxPolicyTargetSchema.optional(),
      grants: z.array(sandboxGrantSchema),
      github: sandboxGitHubAccessSchema.nullable().default(null),
    }),
  );
