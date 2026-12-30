import { listVolume } from "@traycer/protocol/common/list-volume";
import { LIST_READ_HEADER } from "@traycer/protocol/common/list-read";
import { z } from "zod";
import {
  hostOwnerPrincipalSchema,
  hostRegistryKindSchema,
} from "@traycer/protocol/host/host-status";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";

const ownershipSchema = z
  .object({
    hostId: z.string().min(1),
    owner: hostOwnerPrincipalSchema,
    kind: hostRegistryKindSchema,
    sharingGeneration: z.number().int().nonnegative().nullable().optional(),
    environmentId: z.string().min(1).nullable().optional(),
  })
  .transform((host) => ({
    ...host,
    sharingGeneration: host.sharingGeneration ?? null,
    environmentId: host.environmentId ?? null,
  }));
const ownershipListSchema = z.object({ hosts: z.array(ownershipSchema) });
export type HostOwnership = z.infer<typeof ownershipSchema>;
export type HostOwnershipResult =
  | { readonly kind: "ok"; readonly host: HostOwnership }
  | { readonly kind: "not-found" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "network-error" };

/**
 * Two sharing generations that are both named must agree. One that a
 * computer or a directory cannot name decides nothing.
 */
export function generationsAgree(
  left: number | null,
  right: number | null,
): boolean {
  return left === null || right === null || left === right;
}

/** Reads ownership; never makes a host addressable. */
export function readHostOwnershipViaHttp(
  authnBaseUrl: string,
  bearer: string,
  hostId: string,
): Promise<HostOwnershipResult> {
  return readOwnership(authnBaseUrl, bearer, hostId, 10_000, false);
}

/**
 * {@link readHostOwnershipViaHttp} for a claim of `hostId`. Naming the
 * computer lets the cloud answer a team's computer to the account that gave
 * it, after the team removed that account.
 */
export function readClaimableHostOwnershipViaHttp(
  authnBaseUrl: string,
  bearer: string,
  hostId: string,
): Promise<HostOwnershipResult> {
  return readOwnership(authnBaseUrl, bearer, hostId, 10_000, true);
}

/** {@link readHostOwnershipViaHttp} for a caller with less than its wait left. */
export function readHostOwnershipWithin(
  authnBaseUrl: string,
  bearer: string,
  hostId: string,
  timeoutMs: number,
): Promise<HostOwnershipResult> {
  return readOwnership(authnBaseUrl, bearer, hostId, timeoutMs, false);
}

async function readOwnership(
  authnBaseUrl: string,
  bearer: string,
  hostId: string,
  timeoutMs: number,
  forClaim: boolean,
): Promise<HostOwnershipResult> {
  const base = authnBaseUrl.endsWith("/") ? authnBaseUrl : `${authnBaseUrl}/`;
  const url = new URL("api/v3/hosts", base);
  // `remoteAccess` keeps a computer left Off listed by an authn from before
  // Remote access was always on; nothing reads the field.
  url.searchParams.set("include", "owner,remoteAccess,sandboxState,binding");
  if (forClaim) url.searchParams.set("claimHostId", hostId);
  const abort = composeRequestAbort(null, timeoutMs);
  try {
    const header = listVolume.header("host-ownership:user-action", true);
    const response = await listVolume.dispatch(header, () =>
      untilAborted(
        fetch(url.toString(), {
          headers: {
            [LIST_READ_HEADER]: header,
            Authorization: `Bearer ${bearer}`,
            Accept: "application/json",
          },
          redirect: "manual",
          signal: abort.signal,
        }),
        abort.signal,
      ),
    );
    if (response.status === 401 || response.status === 403)
      return { kind: "unauthorized" };
    if (response.status !== 200) return { kind: "network-error" };
    const raw: unknown = JSON.parse(
      await untilAborted(response.text(), abort.signal),
    );
    const parsed = ownershipListSchema.safeParse(raw);
    if (!parsed.success) return { kind: "network-error" };
    listVolume.note("hosts", "accepted");
    const host = parsed.data.hosts.find((row) => row.hostId === hostId);
    return host === undefined ? { kind: "not-found" } : { kind: "ok", host };
  } catch {
    return { kind: "network-error" };
  } finally {
    abort.clear();
  }
}
