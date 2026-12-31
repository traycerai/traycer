import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { use, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { useIndexArtifactPathSource } from "@/hooks/epic/use-index-artifact-path-source";
import {
  resolveIndexArtifactPath,
  type IndexArtifactPathSource,
} from "@/lib/host/resolve-index-artifact-path";
import {
  NO_OUTSIDE_REFERENCE,
  type ArtifactOutsideReference,
  type ArtifactOutsideReferenceResolver,
} from "@/lib/sandbox/artifact-serving";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";
import { createArtifactOutsideReferenceResolver } from "./artifact-object-paths";

type ScopedResolver = (
  path: string,
  signal: AbortSignal,
  isMountedResolver: () => boolean,
) => ArtifactOutsideReference | Promise<ArtifactOutsideReference>;

/**
 * How a page's references outside its artifact resolve:
 * - `live`: against the tree as it is now.
 * - `paused`: as unavailable while what the page shows waits for a current
 *   answer. The page keeps its resolver, and what was resolved before the
 *   pause no longer counts.
 * - `none`: not at all, as for a captured version.
 */
export type OutsideLookup = "live" | "paused" | "none";

const PAUSED: ScopedResolver = () => "unavailable";

/** The delegate lookups go to, and the demand they hold while it is. */
interface MountedResolver {
  readonly resolve: ScopedResolver;
  readonly demand: AbortSignal;
}

const STANDING_DEMAND = new AbortController().signal;

async function resolveBoundReference({
  queryClient,
  source,
  path,
  signal,
  isMountedResolver,
}: {
  readonly queryClient: QueryClient;
  readonly source: IndexArtifactPathSource;
  readonly path: string;
  readonly signal: AbortSignal;
  readonly isMountedResolver: () => boolean;
}): Promise<ArtifactOutsideReference> {
  const { client, session } = source;
  if (client === null) return "unavailable";
  const answer = await resolveIndexArtifactPath(
    queryClient,
    source,
    path,
    signal,
  );
  if (answer.kind !== "answer") return "unavailable";
  const isCurrent = (): boolean => isMountedResolver() && answer.isCurrent();
  if (!isCurrent()) return "unavailable";
  if (answer.path.result === "notFound") return { kind: "missing", isCurrent };
  if (
    answer.path.result !== "artifact" ||
    answer.path.object.coverage === "unavailable"
  ) {
    return "unavailable";
  }
  const object = answer.path.object.object;
  if (object === null) return { kind: "missing", isCurrent };
  const readSpan = createHostObjectReader({
    epicId: session.epicId,
    request: async (method, params, signal) => {
      if (!isCurrent()) return { kind: "unavailable", reason: "failed" };
      try {
        return await client.requestWithOptions(method, params, {
          signal,
          dispatchSignal: guardHostDispatch(
            AbortSignal.any([signal]),
            isCurrent,
          ),
          responseTimeoutMs: null,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
        });
      } catch (error) {
        if (!isCurrent()) return { kind: "unavailable", reason: "failed" };
        throw error;
      }
    },
  });
  const { sha256, byteLength, mediaType } = object;
  return {
    entry: { sha256, byteLength, mediaType },
    readSpan,
    authorityKey: answer.authorityKey,
    isCurrent,
  };
}

function createScopedResolver({
  lookup,
  projected,
  source,
  epicId,
  queryClient,
}: {
  readonly lookup: OutsideLookup;
  readonly projected: ArtifactsSlice | null;
  readonly source: IndexArtifactPathSource | null;
  readonly epicId: string;
  readonly queryClient: QueryClient | null;
}): ScopedResolver {
  if (lookup === "none") return NO_OUTSIDE_REFERENCE;
  if (lookup === "paused") return PAUSED;
  if (projected !== null)
    return createArtifactOutsideReferenceResolver(projected);
  if (source?.session.epicId !== epicId || queryClient === null)
    return () => "unavailable";
  return (path, signal, isMountedResolver) =>
    resolveBoundReference({
      queryClient,
      source,
      path,
      signal,
      isMountedResolver,
    });
}

/** Refresh destinations without reloading the mounted page. */
export function useStableOutsideReferenceResolver(
  artifacts: ArtifactsSlice,
  epicId: string,
  lookup: OutsideLookup,
): ArtifactOutsideReferenceResolver {
  const source = useIndexArtifactPathSource();
  const queryClient = use(QueryClientContext) ?? null;
  const projected = lookup === "live" && source === null ? artifacts : null;
  const resolver = useMemo(
    () =>
      createScopedResolver({ lookup, projected, source, epicId, queryClient }),
    [epicId, lookup, projected, queryClient, source],
  );
  const current = useRef<MountedResolver>({
    resolve: resolver,
    demand: STANDING_DEMAND,
  });
  useLayoutEffect(() => {
    const demand = new AbortController();
    current.current = { resolve: resolver, demand: demand.signal };
    return () => {
      // A lookup still in flight loses its demand with the delegate it
      // started under, so a path read queued for it is not sent for it.
      demand.abort();
      current.current = {
        resolve: NO_OUTSIDE_REFERENCE,
        demand: demand.signal,
      };
    };
  }, [resolver]);
  const resolveCurrent = useCallback((path: string, signal: AbortSignal) => {
    const { resolve, demand } = current.current;
    return resolve(
      path,
      AbortSignal.any([signal, demand]),
      () => current.current.resolve === resolve,
    );
  }, []);
  return lookup === "none" ? NO_OUTSIDE_REFERENCE : resolveCurrent;
}
