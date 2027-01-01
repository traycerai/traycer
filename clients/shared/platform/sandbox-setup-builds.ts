import { z } from "zod";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { type EnvironmentTransport } from "../environment/environment-cloud";

const idSchema = z.string().min(1);
const sequenceSchema = z.int().positive();
const pathSegment = /^[A-Za-z0-9_-]{1,128}$/u;
const codedResponseSchema = z.object({ code: z.string() });
/**
 * How long Rebuild, Cancel, "Use this" and a log read wait. A call the server
 * can still complete after the app gave up must not be bounded shorter than the
 * server bounds it: traycer-server forwards Rebuild and "Use this" to its
 * write service with the 60 s standard forward tier, and the log route's 15 s
 * storage read starts after its permission and database reads.
 */
const SETUP_BUILD_CALL_TIMEOUT_MS = 60_000;
/**
 * How long the builds list waits. No bound in the app can match the server's
 * for this read: its 30 s request budget is enforced by nothing in front of
 * it, and the bound a client meets is Cloud Run's 3,600 s request timeout. A
 * late answer to this read changes nothing, since the next poll reads again,
 * so it gives up sooner and a hung poll reports its failure sooner.
 */
const SETUP_BUILD_LIST_TIMEOUT_MS = 30_000;
/**
 * How long a call waits for its proxy token. This bound is separate from the
 * call's own bound, so a slow token never shortens it: a call may take this
 * long plus its own bound. The desktop provider bounds a cold acquisition at
 * 15 s and then answers `null`, and this bound is longer than that, so the
 * provider's answer comes first.
 */
const PROXY_TOKEN_TIMEOUT_MS = 20_000;
export const sandboxSetupApprovalSchema = z.object({
  os: z.enum(["linux", "windows"]),
  turnOnCount: sequenceSchema,
  approvalNumber: sequenceSchema,
});

const workStageSchema = z.enum(["installing-tools", "storing"]);
/** The two stages in which a build is at work, and can fail. */
export type SandboxSetupWorkStage = z.infer<typeof workStageSchema>;

const buildFields = sandboxSetupApprovalSchema.extend({
  buildId: idSchema,
  versionId: idSchema,
  buildNumber: sequenceSchema.nullable(),
  // A value a later server adds is read, not refused, and shows no reason.
  reason: z.string(),
  startedAt: z.int().nonnegative().nullable(),
  endedAt: z.int().nonnegative().nullable(),
  imageCreatedAt: z.int().nonnegative().nullable(),
  costMillicredits: z.int().nonnegative(),
  payer: z.object({ kind: z.string(), id: idSchema }).nullable(),
  /**
   * Going back to this build needs no new one. Missing from a server too old to
   * send it, which is not known rather than no.
   */
  imageReusable: z.boolean().optional(),
  // `null` from a server too old to send it, and for a stage a later one adds.
  stage: z
    .enum(["queued", ...workStageSchema.options, "ready", "failed"])
    .nullable()
    .catch(null),
});

const sandboxSetupFailureKindSchema = z.enum([
  "script",
  "platform",
  "replaced",
  "stopped",
  // Somebody cancelled it: the server lists it as failed, and it is no failure.
  "cancelled",
]);
type SandboxSetupFailureKind = z.infer<typeof sandboxSetupFailureKindSchema>;

/** A failed build's kind if this app knows it, else null. */
export function knownSandboxSetupFailureKind(
  failureKind: string,
): SandboxSetupFailureKind | null {
  const known = sandboxSetupFailureKindSchema.safeParse(failureKind);
  return known.success ? known.data : null;
}

const buildSchema = z.discriminatedUnion("state", [
  buildFields.extend({
    state: z.enum(["queued", "running", "built", "nothing-new"]),
    failedStep: z.null(),
    failureKind: z.null(),
  }),
  buildFields.extend({
    state: z.literal("failed"),
    failedStep: z.string(),
    // A kind a later server adds is read, not refused, and drawn as an
    // ordinary failure; `knownSandboxSetupFailureKind` names the known ones.
    failureKind: z.string(),
    /** The stage it failed in, read as `stage` is. */
    failedStage: workStageSchema.nullable().catch(null),
    /** Why it failed; `null` from a server too old to send it. */
    failureMessage: z.string().nullable().default(null),
  }),
]);

/**
 * Every surface shows only its own platform's builds, so a row for a platform
 * this app does not know is dropped rather than refusing the whole list.
 */
const knownPlatformRowSchema = z.looseObject({
  os: sandboxSetupApprovalSchema.shape.os,
});
const buildListSchema = z.object({
  builds: z
    .array(z.unknown())
    .transform((rows) =>
      rows.filter((row) => knownPlatformRowSchema.safeParse(row).success),
    )
    .pipe(z.array(buildSchema)),
});

export type SandboxSetupBuild = z.infer<typeof buildSchema>;

/**
 * The build a version's setup shows: its newest on that platform, whatever
 * turn-on count it ran at. A build keeps the count it ran under, and turning
 * setup off and on leaves a version's builds, logs and image standing. A build
 * the switch stopped is no result of the version's, so it is passed over: the
 * build before it still stands, and a current approval with none left is
 * built again at the next turn-on. `builds` is the list's own order, newest first.
 */
export function sandboxSetupVersionBuild(
  builds: readonly SandboxSetupBuild[],
  version: {
    readonly versionId: string;
    readonly os: SandboxSetupBuild["os"] | "macos";
  },
): SandboxSetupBuild | undefined {
  return builds.find(
    (build) =>
      build.versionId === version.versionId &&
      build.os === version.os &&
      build.failureKind !== "stopped",
  );
}
export type SandboxSetupApproval = z.infer<typeof sandboxSetupApprovalSchema>;
const sandboxSetupBuildLogPageSchema = z.object({
  text: z.string(),
  before: z.string().min(1).nullable(),
  detail: z.string().nullable(),
});
export type SandboxSetupBuildLogPage = z.infer<
  typeof sandboxSetupBuildLogPageSchema
>;

type SandboxSetupServerFailure =
  | { readonly kind: "route-missing" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "no-response" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "refused"; readonly status: number };

export type SandboxSetupServerResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | SandboxSetupServerFailure;

export type SandboxSetupBuildReturn<K extends keyof SandboxSetupBuildCalls> =
  SandboxSetupBuildCalls[K] extends (...args: never[]) => infer Result
    ? Result
    : never;

export interface SandboxSetupBuildCalls {
  listSandboxSetupBuilds(
    bearer: string,
    environmentId: string,
  ): Promise<SandboxSetupServerResult<{ builds: SandboxSetupBuild[] }>>;
  readSandboxSetupBuildLog(
    bearer: string,
    environmentId: string,
    buildId: string,
    before: string | null,
  ): Promise<SandboxSetupServerResult<SandboxSetupBuildLogPage>>;
  rebuildSandboxSetup(
    bearer: string,
    environmentId: string,
    approval: SandboxSetupApproval,
  ): Promise<SandboxSetupServerResult<{ buildId: string }>>;
  /** Refused with 409 when nothing is building or another setup was saved. */
  cancelSandboxSetupBuild(
    bearer: string,
    environmentId: string,
    approval: SandboxSetupApproval,
  ): Promise<SandboxSetupServerResult<{ buildIds: string[] }>>;
  useSandboxSetupBuild(
    bearer: string,
    environmentId: string,
    buildId: string,
    turnOnCount: number,
  ): Promise<
    SandboxSetupServerResult<SandboxSetupApproval & { versionId: string }>
  >;
}

export function createSandboxSetupBuildCalls(
  serverBaseUrl: string,
  readProxyToken: () => Promise<string | null>,
  transport: EnvironmentTransport,
): SandboxSetupBuildCalls {
  const base = serverBaseUrl.endsWith("/")
    ? serverBaseUrl
    : `${serverBaseUrl}/`;

  async function request<T>(
    bearer: string,
    environmentId: string,
    segments: readonly string[],
    body: unknown,
    schema: z.ZodType<T>,
    before: string | null,
    timeoutMs: number,
  ): Promise<SandboxSetupServerResult<T>> {
    if (
      ![environmentId, ...segments].every((segment) =>
        pathSegment.test(segment),
      )
    ) {
      return { kind: "unavailable" };
    }
    const tokenAbort = composeRequestAbort(null, PROXY_TOKEN_TIMEOUT_MS);
    let proxyToken: string | null;
    try {
      proxyToken = await untilAborted(readProxyToken(), tokenAbort.signal);
    } catch {
      return { kind: "no-response" };
    } finally {
      tokenAbort.clear();
    }
    const abort = composeRequestAbort(null, timeoutMs);
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${bearer}`,
        Accept: "application/json",
      };
      if (proxyToken !== null)
        headers["Proxy-Authorization"] = `Bearer ${proxyToken}`;
      if (body !== null) headers["Content-Type"] = "application/json";
      const path = [
        "api/sandboxes/setup/environments",
        environmentId,
        ...segments,
      ].join("/");
      const url = new URL(path, base);
      if (before !== null) url.searchParams.set("before", before);
      const answer = await untilAborted(
        transport({
          url: url.toString(),
          method: body === null ? "GET" : "POST",
          headers,
          body,
          signal: abort.signal,
        }),
        abort.signal,
      );
      if (answer.status === 401 || answer.status === 403) {
        return { kind: "unauthorized" };
      }
      const data = readBuildResponseBody(answer.text);
      if (answer.status === 404) {
        const parsed = codedResponseSchema.safeParse(data);
        if (!parsed.success || parsed.data.code === "ROUTE_NOT_FOUND") {
          return { kind: "route-missing" };
        }
      }
      if (answer.status < 200 || answer.status >= 300) {
        return { kind: "refused", status: answer.status };
      }
      const validated = schema.safeParse(data);
      return validated.success
        ? { kind: "ok", value: validated.data }
        : { kind: "unavailable" };
    } catch {
      return { kind: "no-response" };
    } finally {
      abort.clear();
    }
  }

  return {
    listSandboxSetupBuilds: (bearer, environmentId) =>
      request(
        bearer,
        environmentId,
        ["builds"],
        null,
        buildListSchema,
        null,
        SETUP_BUILD_LIST_TIMEOUT_MS,
      ),
    readSandboxSetupBuildLog: (bearer, environmentId, buildId, before) =>
      request(
        bearer,
        environmentId,
        ["builds", buildId, "log"],
        null,
        sandboxSetupBuildLogPageSchema,
        before,
        SETUP_BUILD_CALL_TIMEOUT_MS,
      ),
    rebuildSandboxSetup: (bearer, environmentId, approval) =>
      request(
        bearer,
        environmentId,
        ["rebuild"],
        approval,
        z.object({ buildId: idSchema }),
        null,
        SETUP_BUILD_CALL_TIMEOUT_MS,
      ),
    cancelSandboxSetupBuild: (bearer, environmentId, approval) =>
      request(
        bearer,
        environmentId,
        ["cancel"],
        approval,
        z.object({ buildIds: z.array(idSchema) }),
        null,
        SETUP_BUILD_CALL_TIMEOUT_MS,
      ),
    useSandboxSetupBuild: (bearer, environmentId, buildId, turnOnCount) =>
      request(
        bearer,
        environmentId,
        ["builds", buildId, "use"],
        { turnOnCount },
        sandboxSetupApprovalSchema.extend({ versionId: idSchema }),
        null,
        SETUP_BUILD_CALL_TIMEOUT_MS,
      ),
  };
}

function readBuildResponseBody(text: string | null): unknown {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return null;
  }
}
