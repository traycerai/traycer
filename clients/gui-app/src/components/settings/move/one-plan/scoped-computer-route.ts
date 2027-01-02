import { environmentCountsListSchema } from "@traycer/protocol/environment/operation-codecs";
import type { EnvironmentCounts } from "@traycer/protocol/environment/environment-operations";
import { useState } from "react";
import { queryOptions, useQueries } from "@tanstack/react-query";
import {
  sameOwner,
  type EnvironmentBinding,
} from "@traycer/protocol/environment/multi-environment";
import type { OnePlanMoveReading } from "@/hooks/environment/use-one-plan-move";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";
import { useVerifiedSession } from "@/hooks/auth/use-verified-session";
import {
  computerPlacements,
  computerMethod,
  type ComputerAddress,
} from "@/hooks/environment/computer-placement";
import {
  scopedIdentity,
  scopedAuthn,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { onePlanMoveKeys } from "@/lib/query-keys/one-plan-move-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  type MoveDestination,
  type MoveDialogRequest,
} from "@/stores/settings/one-plan-move-store";
import type { MoveReview } from "./move-review-model";

export function computerDestination(home: JoinedEnvironment): MoveDestination {
  return home.personal
    ? { kind: "personal", environmentId: home.id }
    : { kind: "team", teamId: home.ownerId, environmentId: home.id };
}

export function matches(home: JoinedEnvironment, destination: MoveDestination) {
  if (destination.kind === "local") return false;
  if (
    destination.kind === "team" &&
    (home.personal || destination.teamId !== home.ownerId)
  )
    return false;
  if (destination.kind === "personal" && !home.personal) return false;
  return destination.environmentId === undefined
    ? home.isDefault
    : home.id === destination.environmentId;
}

interface ComputerSource {
  identity: DirectoryIdentity;
  binding: EnvironmentBinding;
  source: JoinedEnvironment;
}

function optionSubtitle(
  identity: DirectoryIdentity,
  home: JoinedEnvironment,
  facts: EnvironmentCounts | undefined,
) {
  const entry = identity.directory.authorized.find(
    (row) => row.environmentId === home.id,
  );
  const parts: string[] = [];
  if (home.personal) parts.push("Only you");
  else if (entry?.audience === "everyone") parts.push("Everyone");
  else if (facts)
    parts.push(
      facts.peopleCount === 1 ? "1 person" : `${facts.peopleCount} people`,
    );
  const count = facts?.computerCount;
  if (count === 0) parts.push("No computers");
  else if (count !== undefined && count !== null)
    parts.push(count === 1 ? "1 computer" : `${count} computers`);
  return parts.join(" · ");
}

export function moveOptions(input: {
  origin: ComputerSource;
  homes: JoinedEnvironment[];
  counts: Map<string, EnvironmentCounts>;
  hostName: string;
}) {
  const { origin, homes, counts, hostName } = input;
  const { identity, binding, source } = origin;
  const currentId = binding.mode === "local" ? "local" : source.id;
  const options = homes
    .filter(
      (home) =>
        home.id === currentId || home.capabilities.includes("moveComputerIn"),
    )
    .map((home) => ({
      id: home.id,
      title: environmentLabel(home),
      icon: home.personal ? ("personal" as const) : ("team" as const),
      subtitle: optionSubtitle(identity, home, counts.get(home.id)),
      destination: computerDestination(home),
    }));
  const local = {
    id: "local",
    title: "Local",
    icon: "local" as const,
    subtitle: `${hostName}’s own settings`,
    destination: { kind: "local" as const },
  };
  return { currentId, options: [...options, local] };
}

export function useComputerCounts(identity: DirectoryIdentity | null) {
  const source = useEnvironmentCloud();
  const queries = useQueries({
    queries:
      source &&
      identity &&
      computerMethod(identity, "scoped.environment.counts")
        ? identity.directory.owners.map(({ owner, directoryRevision }) => {
            const query =
              owner.kind === "personal"
                ? ""
                : "?teamId=" + encodeURIComponent(owner.teamId);
            const queryFn = () =>
              scopedAuthn(source(), identity, {
                method: "scoped.environment.counts",
                path: "api/v3/environments/counts" + query,
                schema: environmentCountsListSchema,
              });
            return queryOptions({
              queryKey: [
                "environment",
                "move",
                "counts",
                identity.userId,
                identity.actingEnvironmentId,
                owner,
                directoryRevision,
              ],
              meta: signInReadMeta(identity.userId, null),
              queryFn,
              retry: false,
              gcTime: 0,
            });
          })
        : [],
  });
  const owners = new Map(
    identity?.directory.authorized.map((entry) => [
      entry.environmentId,
      entry.owner,
    ]),
  );
  const counts = new Map<string, EnvironmentCounts>();
  queries.forEach((query, index) => {
    if (!identity || !query.data || query.isError) return;
    const group = identity.directory.owners[index];
    for (const row of query.data) {
      if (row.directoryRevision !== group.directoryRevision) continue;
      const owner = owners.get(row.environmentId);
      if (owner && sameOwner(owner, group.owner))
        counts.set(row.environmentId, row);
    }
  });
  return counts;
}

export function useComputerSources(
  request: Pick<
    MoveDialogRequest,
    "hostId" | "sourceEnvironmentId" | "opening"
  >,
) {
  const identity = scopedIdentity(
    useAuthStore((state) => state.contextMetadata),
  );
  const teams = useAuthStore((state) => state.shareableTeams);
  const session = useVerifiedSession();
  const [opening] = useState(session);
  const cloud = useEnvironmentCloud();
  const homes = identity
    ? authorizedHomes(identity.directory, teams, identity.userId)
    : [];
  const entries = new Map(
    identity?.directory.authorized.map((entry) => [entry.environmentId, entry]),
  );
  const visible = homes.filter(
    (home) =>
      home.capabilities.includes("useComputer") &&
      (!request.sourceEnvironmentId || home.id === request.sourceEnvironmentId),
  );
  const queries = useQueries({
    queries:
      identity &&
      session &&
      session === opening &&
      cloud &&
      computerMethod(identity, "scoped.host.directory")
        ? visible.map((home) =>
            queryOptions({
              queryKey: onePlanMoveKeys.placements(
                session,
                request.opening,
                home.id,
                [identity.actingEnvironmentId, entries.get(home.id)],
              ),
              meta: signInReadMeta(identity.userId, null),
              queryFn: computerPlacements.bind(
                null,
                cloud(),
                identity,
                home.id,
              ),
              retry: false,
              gcTime: 0,
              staleTime: Infinity,
            }),
          )
        : [],
  });
  const sources: ComputerSource[] = [];
  queries.forEach((query, index) => {
    const home = visible[index];
    if (!identity || !query.data || query.isError) return;
    for (const binding of query.data) {
      if (binding.hostId === request.hostId)
        sources.push({ binding, source: home, identity });
    }
  });
  const pending = queries.some((q) => q.isFetching);
  const origin = sources.length === 1 ? sources.at(0) : undefined;
  const retry = () => {
    for (const query of queries) void query.refetch();
  };
  return { homes, origin, pending, retry };
}

export function scopedComputerReview(
  review: MoveReview,
  address: ComputerAddress,
  reading: OnePlanMoveReading,
): MoveReview {
  const { source, destination, binding } = address;
  const { plan, target } = reading;
  const computer =
    target.sourceSnapshot?.hostOs === "macos" ? "Mac" : "computer";
  if (!plan.disclosure)
    throw new Error("Could not read what this move changes.");
  const { additionalReaderCount, stoppedChatCount } = plan.disclosure;
  const from = binding.mode === "local" ? "Local" : environmentLabel(source);
  const counts = [
    additionalReaderCount === 1
      ? "1 more person can use it."
      : `${additionalReaderCount} more people can use it.`,
    stoppedChatCount === 1
      ? "1 chat stops."
      : `${stoppedChatCount} chats stop.`,
  ];
  return {
    ...review,
    title: review.title + "?",
    confirmLabel: `Move this ${computer}`,
    subtitle: destination
      ? `This ${computer} leaves ${from}. It can only reach computers in ${destination.name}.`
      : review.subtitle,
    intro: counts,
    footer:
      binding.mode === "local" ? review.footer : `Your tasks stay in ${from}.`,
  };
}
