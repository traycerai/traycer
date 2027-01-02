import { queryOptions, useQueries } from "@tanstack/react-query";
import { discoveryListSchema } from "@traycer/protocol/environment/operation-codecs";
import type { Discovery } from "@traycer/protocol/environment/environment-operations";
import {
  scopedAuthn,
  negotiated,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { teamPath } from "../members/people-service";

// A team can withdraw access independently of a slow or unavailable sibling.
export function useOutsideEnvironments(identity: DirectoryIdentity | null) {
  const source = useEnvironmentCloud();
  const teams =
    identity && negotiated(identity, "scoped.directory.discovery")
      ? identity.directory.owners.flatMap(
          ({ owner, seatId, directoryRevision }) =>
            owner.kind === "team" && seatId
              ? [{ identity, teamId: owner.teamId, seatId, directoryRevision }]
              : [],
        )
      : [];
  const results = useQueries({
    queries: teams.map(
      ({ identity: viewer, teamId, seatId, directoryRevision }) => {
        const queryFn = () =>
          scopedAuthn(openCloud(source), viewer, {
            method: "scoped.directory.discovery",
            path: teamPath(teamId) + "/discovery",
            schema: discoveryListSchema,
          });
        return queryOptions({
          queryKey: [
            "environment-discovery",
            viewer.userId,
            viewer.actingEnvironmentId,
            currentViewerGeneration(),
            teamId,
            seatId,
            directoryRevision,
            viewer.directory.authorized
              .filter(
                (row) =>
                  row.owner.kind === "team" && row.owner.teamId === teamId,
              )
              .map((row) => [
                row.environmentId,
                row.generation,
                row.accessRevision,
              ]),
          ],
          queryFn,
          meta: signInReadMeta(viewer.userId, null),
          retry: false,
          gcTime: 0,
          enabled: source !== null,
        });
      },
    ),
  });
  const outside = new Map<string, readonly Discovery[]>();
  results.forEach(({ data, isError }, index) => {
    if (!data) return;
    // A failed reread cannot undo a confirmed withdrawal or permit a write.
    outside.set(
      teams[index].teamId,
      isError || !source
        ? data.map((row): Discovery => ({
            ...row,
            capabilities: [],
            ownRequest: "eligible",
            ownRequestId: null,
          }))
        : data,
    );
  });
  return outside;
}
