import { useState, type ReactNode } from "react";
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

function SpendDetails({
  scope,
  all,
  controls,
}: {
  scope: SpendScope;
  all: boolean;
  controls: ReactNode;
}) {
  const source = useEnvironmentCloud();
  const { identity } = scope;
  const queryFn = () => readSpend(openCloud(source), scope, all);
  const read = useQuery(
    queryOptions({
      queryKey: spendKeys.usage(identity.userId, {
        generation: currentViewerGeneration(),
        acting: identity.actingEnvironmentId,
        owner: scope.owner,
        selected: scope.selected?.id,
        homes: scope.group.choices,
        outside: all
          ? scope.group.outside?.map((row) => [
              row.environmentId,
              row.capabilities,
            ])
          : undefined,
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
      <div
        role="alert"
        className="flex min-w-0 flex-wrap items-center gap-2 p-4"
      >
        <span className="min-w-0 wrap-anywhere">
          {CLOUD_UNAVAILABLE_MESSAGE}
        </span>
        {controls}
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
        controls={controls}
      />
    );
  return (
    <EnvironmentSpend scope={scope} spend={read.data[0]} controls={controls} />
  );
}

function SpendLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="min-w-0 max-w-full"
      onClick={onClick}
    >
      <span className="truncate">{label}</span>
    </Button>
  );
}

function ownerKey(scope: SpendScope) {
  return JSON.stringify([scope.owner.owner, scope.owner.seatId]);
}

function SpendPages({
  detail,
  outside,
}: {
  detail: SpendScope | null;
  outside: readonly SpendScope[];
}) {
  const [target, setTarget] = useState<string | null>(null);
  const totals = [
    ...(detail && canReadAll(detail) ? [detail] : []),
    ...outside,
  ];
  const chosen = totals.find((item) => ownerKey(item) === target);
  const scope = chosen ?? detail ?? outside[0];
  const all = Boolean(chosen || !detail);
  const controls = (
    <>
      {all && detail?.selected ? (
        <SpendLink
          label={environmentLabel(detail.selected)}
          onClick={() => setTarget(null)}
        />
      ) : null}
      {totals.map((item) =>
        all && scope === item ? null : (
          <SpendLink
            key={ownerKey(item)}
            label={`All ${item.group.name} environments`}
            onClick={() => setTarget(ownerKey(item))}
          />
        ),
      )}
    </>
  );
  return (
    <SpendDetails
      key={JSON.stringify([scope.owner.owner, scope.owner.seatId, all])}
      scope={scope}
      all={all}
      controls={controls}
    />
  );
}

export function LiveEnvironmentSpend() {
  const access = useSpendScope();
  if (!access) return <p role="alert">{CLOUD_UNAVAILABLE_MESSAGE}</p>;
  const { detail, outside } = access;
  const { identity } = detail ?? outside[0];
  return (
    <SpendPages
      key={JSON.stringify([
        currentViewerGeneration(),
        identity.userId,
        identity.actingEnvironmentId,
        detail?.owner.seatId,
        detail?.selected?.id,
        detail?.selected?.generation,
      ])}
      detail={detail}
      outside={outside}
    />
  );
}
