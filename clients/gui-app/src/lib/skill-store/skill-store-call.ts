import type { z } from "zod";
import type { SkillsRoute } from "@traycer-clients/shared/host-client/skills-request";
import type { AuthService } from "@/lib/auth/auth-service";
import { skillRefusalSchema, skillStaleSchema } from "./skill-store-answers";

export type SkillStoreAuth = Pick<AuthService, "skillsRequest">;

/** Who calls the store and where: the person signed in, in the environment whose settings are open. */
export interface SkillStoreCaller {
  readonly auth: SkillStoreAuth;
  readonly environmentId: string;
}

/** The refusals the app can explain, each with the line its notice shows under the first. */
const EXPLAINED_REFUSALS: ReadonlyMap<string, string> = new Map([
  ["skill_reviewer_only", "Only an admin can do this."],
  ["skill_personal_reviewer_only", "Only an admin can do this."],
  // An old version that applied only to a bot or a task, on a skill since moved.
  ["skill_no_places", "That version would apply nowhere."],
]);

interface SkillStoreAnswer {
  readonly status: number;
  /** The answer's JSON; undefined when it had none. */
  readonly body: unknown;
}

/**
 * One call to the skill store. A failure the app can explain throws with the
 * line its notice shows under the first; every other answer, a refusal
 * included, is returned for the caller to read.
 */
async function callSkillStore(
  caller: SkillStoreCaller,
  route: SkillsRoute,
  fields: object,
): Promise<SkillStoreAnswer> {
  const result = await caller.auth.skillsRequest(route, {
    caller: { as: "person", environmentId: caller.environmentId },
    ...fields,
  });
  if (result.kind === "no_response")
    throw new Error("Couldn't reach Traycer. Try again in a moment.");
  if (result.kind === "unauthorized" || result.status === 401)
    throw new Error("Sign in again.");
  const body = jsonOf(result.text);
  const explained = refusalLine(body);
  if (explained !== null) throw new Error(explained);
  return { status: result.status, body };
}

function jsonOf(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function refusalLine(body: unknown): string | null {
  const refusal = skillRefusalSchema.safeParse(body);
  if (!refusal.success) return null;
  return EXPLAINED_REFUSALS.get(refusal.data.code) ?? null;
}

/** A read's answer as `schema` holds it. Anything else fails, and the page says it could not read. */
export async function readSkillStore<T>(
  caller: SkillStoreCaller,
  route: Exclude<SkillsRoute, "write">,
  fields: object,
  schema: z.ZodType<T>,
): Promise<T> {
  const answer = await callSkillStore(caller, route, fields);
  const parsed = answer.status === 200 ? schema.safeParse(answer.body) : null;
  if (parsed === null || !parsed.success) throw new Error();
  return parsed.data;
}

/**
 * A write's answer: its JSON once it was made, or `stale` when it came too
 * late (409) and nothing was written. Any other answer fails with no reason
 * the app can give.
 */
export async function writeSkillStore(
  caller: SkillStoreCaller,
  operation: object,
): Promise<
  | { readonly kind: "written"; readonly answer: unknown }
  | { readonly kind: "stale" }
> {
  const answer = await callSkillStore(caller, "write", { operation });
  if (answer.status === 200) return { kind: "written", answer: answer.body };
  if (answer.status === 409 && skillStaleSchema.safeParse(answer.body).success)
    return { kind: "stale" };
  throw new Error();
}
