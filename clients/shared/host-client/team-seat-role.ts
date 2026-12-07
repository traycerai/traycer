import type { z } from "zod";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import { authnOwnSeatSchema } from "../environment/authn-environment-schemas";
import { environmentPath } from "../environment/environment-cloud";

export type TeamSeatRole = z.infer<
  typeof authnOwnSeatSchema
>["viewer"]["effectiveRole"];

/**
 * The role of the bearer's own seat on a team's environment, from the team's
 * members read. Null whenever that answer does not state it: no answer, a
 * refusal of any kind, or a role this client does not read. A caller treats
 * null as not known, never as a role without write.
 */
export async function readOwnTeamSeatRoleViaHttp(
  authnBaseUrl: string,
  bearer: string,
  environmentId: string,
): Promise<TeamSeatRole | null> {
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  const url = new URL(`${environmentPath(environmentId)}/members`, base);
  const abort = composeRequestAbort(null, 10_000);
  try {
    const response = await untilAborted(
      fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${bearer}`,
          Accept: "application/json",
        },
        redirect: "manual",
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (response.status !== 200) return null;
    const raw: unknown = JSON.parse(
      await untilAborted(response.text(), abort.signal),
    );
    const seat = authnOwnSeatSchema.safeParse(raw);
    return seat.success ? seat.data.viewer.effectiveRole : null;
  } catch {
    return null;
  } finally {
    abort.clear();
  }
}
