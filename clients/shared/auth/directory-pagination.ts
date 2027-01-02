import {
  dispatchScoped,
  readDirectoryPage,
} from "@traycer/protocol/environment/compatibility";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import type { AuthIdentityValidResult } from "./auth-validation-types";
import { untilAborted } from "./request-abort";

type Completion = AuthIdentityValidResult | "restart" | "unavailable";

// The token and viewer stay fixed for this walk. Never append a page to a
// snapshot taken before a seat replacement or an owner revision change.
export async function completeSignInDirectory(
  identity: AuthIdentityValidResult,
  endpoint: string,
  token: string,
  signal: AbortSignal,
): Promise<Completion> {
  const { user, scopedMethods } = identity;
  const first = user.environments.directory;
  if (first === undefined) return identity;
  const viewer = {
    personId: user.user.id,
    actingAs: user.actingAs?.environmentId ?? null,
    seatId: null,
  };
  let snapshot = readDirectoryPage(viewer, first, null);
  const seen = new Set<string>();
  while (typeof snapshot !== "string") {
    const { nextCursor } = snapshot.page;
    if (nextCursor === null) {
      return {
        ...identity,
        user: {
          ...user,
          environments: { ...user.environments, directory: snapshot.page },
        },
      };
    }
    if (!scopedMethods) return identity;
    if (seen.has(nextCursor)) return "unavailable";
    seen.add(nextCursor);
    const request = dispatchScoped(
      "scoped.directory.list",
      scopedMethods,
      "directory",
      () => {
        const url = new URL(endpoint);
        url.searchParams.set("cursor", nextCursor);
        return fetch(url.toString(), {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          redirect: "manual",
          signal,
        });
      },
    );
    if ("kind" in request) return identity;
    const response = await untilAborted(request, signal);
    if (response.status === 409) return "restart";
    if (!response.ok) return "unavailable";
    const page = directoryPageSchema.safeParse(
      await untilAborted(response.json(), signal),
    );
    if (!page.success) return "unavailable";
    snapshot = readDirectoryPage(viewer, page.data, snapshot);
  }
  return "restart";
}
