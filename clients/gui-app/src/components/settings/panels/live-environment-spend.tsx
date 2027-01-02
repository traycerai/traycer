import { useState } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { environmentLabel } from "@/components/environments/environment-view";
import { Button } from "@/components/ui/button";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { spendKeys } from "@/lib/query-keys/environment-spend-keys";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { SettingsPageLoading } from "../settings-page-loading";
import { EnvironmentSpend, EnvironmentSpendTotals } from "./environment-spend";
import { canReadAll, readSpend } from "./environment-spend-service";
import { useSpendScope, type SpendScope } from "./use-spend-scope";

function SpendDetails({ scope }: { scope: SpendScope }) {
  const source = useEnvironmentCloud();
  const [showAll, setShowAll] = useState(false);
  const { identity } = scope;
  const totals = canReadAll(scope);
  const all = totals && showAll;
  const queryFn = () => readSpend(openCloud(source), scope, all);
  const read = useQuery(
    queryOptions({
      queryKey: spendKeys.usage(identity.userId, {
        generation: currentViewerGeneration(),
        acting: identity.actingEnvironmentId,
        owner: scope.owner,
        selected: scope.selected.id,
        homes: scope.group.choices,
        policy: scope.policy,
        all,
      }),
      meta: signInReadMeta(identity.userId, null),
      gcTime: 0,
      retry: false,
      queryFn,
    }),
  );
  if (read.isError)
    return (
      <div role="alert" className="flex items-center justify-between gap-2">
        {CLOUD_UNAVAILABLE_MESSAGE}
        {all ? (
          <Button variant="outline" size="sm" onClick={() => setShowAll(false)}>
            {environmentLabel(scope.selected)}
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={() => void read.refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!read.data) return <SettingsPageLoading />;
  if (all)
    return (
      <EnvironmentSpendTotals
        scope={scope}
        rows={read.data}
        onBack={() => setShowAll(false)}
      />
    );
  return (
    <EnvironmentSpend
      scope={scope}
      spend={read.data[0]}
      onTotals={totals ? () => setShowAll(true) : null}
    />
  );
}

export function LiveEnvironmentSpend() {
  const scope = useSpendScope();
  if (!scope) return <p role="alert">{CLOUD_UNAVAILABLE_MESSAGE}</p>;
  return (
    <SpendDetails
      key={JSON.stringify([
        currentViewerGeneration(),
        scope.identity.userId,
        scope.identity.actingEnvironmentId,
        scope.owner.seatId,
        scope.selected.id,
        scope.selected.generation,
      ])}
      scope={scope}
    />
  );
}
