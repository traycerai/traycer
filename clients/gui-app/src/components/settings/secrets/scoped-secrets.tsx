import { ScopedSecretCreate } from "./scoped-secret-create";
import { useState } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { environmentLabel } from "@/components/environments/environment-view";
import { Button } from "@/components/ui/button";
import { SettingsPanelShell } from "../settings-panel-shell";
import {
  ReachPreview,
  ItemRead,
  ItemFailure,
  ItemSharing,
} from "../environment/item-sharing";
import {
  itemScope,
  localValueAction,
  type Item,
} from "../environment/scoped-item-intent";
import {
  type Reviewed,
  itemVisit,
  useCurrentReach,
  useItems,
  useItemWrite,
  type ItemContext,
} from "../environment/scoped-items";
import {
  EnvironmentSecretValues,
  type SecretValueHome,
} from "./environment-secret-values";
import {
  SecretsListFrame,
  SecretsListRow,
  SecretsListRowOpener,
  SecretsListRowUnder,
} from "./secrets-list-layout";

type Props = { ctx: ItemContext; item: Item };
function secretHomes(ctx: ItemContext, item: Item, info: Reviewed | undefined) {
  const before = info?.result.preview.before ?? [];
  const current = ctx.home;
  const homes: SecretValueHome[] = [
    {
      home: current,
      localVersion: item.state === "exception" ? item.itemRevision : null,
    },
  ];
  const byId = new Map(ctx.homes.map((home) => [home.id, home]));
  for (const row of before) {
    const home = byId.get(row.target.environmentId);
    if (!home || home.id === current.id || row.state === "absent") continue;
    homes.push({
      home,
      localVersion: row.state === "exception" ? row.itemRevision : null,
    });
  }
  return homes;
}
function SecretDetails({ ctx, item }: Props) {
  const reach = useCurrentReach(ctx, item);
  const write = useItemWrite(ctx, item);
  const current = ctx.home;
  const shared = item.source;
  const scope = itemScope(item, current.id);
  const here = { kind: "here" as const, environmentId: current.id };
  const info = reach.isSuccess ? reach.data : undefined;
  const homes = secretHomes(ctx, item, info);
  const sharedVersion = shared?.version ?? item.itemRevision;
  const locked = write.locked;
  const editingLocked = locked || Boolean(write.review);
  if (write.review?.action === "remove" || write.review?.action === "retire") {
    return (
      <section className="grid gap-3 text-ui-sm">
        <strong>Review</strong>
        {write.review.action === "retire" ? (
          <p>Remove {item.key}?</p>
        ) : (
          <>
            <ReachPreview ctx={ctx} review={write.review} />
            {homes.slice(1).map(({ home, localVersion }) => (
              <p key={home.id} className="text-ui-xs">
                {home.name} ·{" "}
                {localVersion === null
                  ? "Shared value"
                  : "Uses a different value"}
              </p>
            ))}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={write.busy}
            onClick={write.cancel}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={locked}
            onClick={() => void write.save(write.review, undefined)}
          >
            Apply
          </Button>
        </div>
      </section>
    );
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 wrap-anywhere">
      {write.error ? <ItemFailure retry={write.retry} /> : null}
      {reach.isError ? (
        <ItemFailure retry={() => void reach.refetch()} />
      ) : null}
      <EnvironmentSecretValues
        key={write.revision}
        name={item.key}
        currentId={current.id}
        homes={homes}
        sharedVersion={sharedVersion}
        pending={editingLocked}
        removeAction={
          write.enabled && current.capabilities.includes("disconnectHere") ? (
            <Button
              variant="outline"
              size="sm"
              disabled={editingLocked}
              onClick={() =>
                write.reviewChange({ action: "remove", scope: here })
              }
            >
              Remove
            </Button>
          ) : null
        }
        localOnly={scope.kind === "here"}
        allowShared={info?.action === "replace"}
        onUseShared={(id, version) => {
          if (id === current.id && version === item.itemRevision)
            void write.save({ action: "follow", scope: here }, undefined);
        }}
        onReplace={(target, value, version) => {
          if (target.kind === "shared") {
            if (info?.action === "replace" && version === sharedVersion)
              void write.save(info, value);
          } else if (target.id === current.id) {
            void write.save(
              { action: localValueAction(item), scope: here },
              value,
            );
          }
        }}
      />
      {write.enabled ? (
        <ItemSharing
          key={"scope-" + write.revision}
          ctx={ctx}
          item={item}
          busy={locked}
          review={write.review}
          onReview={write.reviewScope}
          onSave={(review) => void write.save(review, undefined)}
          onCancel={write.cancel}
        />
      ) : null}
    </div>
  );
}

function SecretRow({
  ctx,
  item,
  expanded,
  onToggle,
}: Props & { expanded: boolean; onToggle: () => void }) {
  const write = useItemWrite(ctx, item);
  if (item.state === "absent")
    return (
      <SecretsListRow tinted={false} attributes={{}}>
        <div className="col-span-full flex flex-wrap items-center justify-between gap-2 py-2 text-ui-sm">
          {item.key}
          <span className="text-muted-foreground">Unset</span>
          {write.error ? <ItemFailure retry={write.retry} /> : null}
          {item.source && ctx.home.capabilities.includes("changeSettings") ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!write.enabled || write.busy || Boolean(write.retry)}
              onClick={() =>
                void write.save(
                  {
                    action: "follow",
                    scope: { kind: "here", environmentId: ctx.home.id },
                  },
                  undefined,
                )
              }
            >
              Use shared value
            </Button>
          ) : null}
        </div>
      </SecretsListRow>
    );
  return (
    <SecretsListRow tinted={expanded} attributes={{}}>
      <SecretsListRowOpener
        name={item.key}
        expanded={expanded}
        onToggle={onToggle}
        tick={null}
        disabled={false}
        testId="environment-value"
      />
      {expanded ? (
        <SecretsListRowUnder panel testId="environment-secret-details">
          <SecretDetails ctx={ctx} item={item} />
        </SecretsListRowUnder>
      ) : null}
    </SecretsListRow>
  );
}

function useSecretRows(ctx: ItemContext) {
  const query = useItems(ctx);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const setOpen = (key: string, open: boolean) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  const rowKey = (item: Item) => JSON.stringify([itemVisit(ctx), item]);
  const [waitingFor, setWaitingFor] = useState<string | null>(null);

  // Creation has already landed. Retry only the list read, and let the
  // matching row own all subsequent previews, shares and receipt checks.
  const refreshCreated = async (name: string) => {
    setWaitingFor(name);

    const result = await query.refetch();
    if (!result.isSuccess) return;
    const matches = result.data.items.filter(
      (item) =>
        item.kind === "secret" && item.os === "any" && item.key === name,
    );
    const item = matches[0];
    if (
      matches.length !== 1 ||
      item.state === "absent" ||
      item.itemRevision === "0"
    )
      return;
    setOpen(rowKey(item), true);
    setWaitingFor(null);
  };
  return {
    query,
    waitingFor,
    refreshCreated,
    cancel: () => setWaitingFor(null),
    expanded,
    setOpen,
    rowKey,
  };
}

export function ScopedSecrets({ ctx }: { ctx: ItemContext }) {
  const {
    query,
    waitingFor,
    refreshCreated,
    cancel,
    expanded,
    setOpen,
    rowKey,
  } = useSecretRows(ctx);
  const secrets =
    query.data?.items.filter((row) => row.kind === "secret") ?? [];
  return (
    <SettingsPanelShell
      title="Secrets"
      description={
        "Values and logins " +
        environmentLabel(ctx.home) +
        "’s agents use on its sandboxes and computers."
      }
      descriptionIncludesScope
      bodyClassName="border-none bg-transparent"
    >
      <ItemRead
        failed={query.isError || !query.isEnabled}
        busy={query.isPending}
        retry={() => {
          if (waitingFor !== null) void refreshCreated(waitingFor);
          else void query.refetch();
        }}
      >
        {waitingFor === null ? (
          <ScopedSecretCreate
            ctx={ctx}
            onCreated={(name) => void refreshCreated(name)}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            {query.isFetching ? (
              <MutedAgentSpinner />
            ) : (
              <ItemFailure retry={() => void refreshCreated(waitingFor)} />
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetching}
              onClick={cancel}
            >
              Cancel
            </Button>
          </div>
        )}
        {secrets.length ? (
          <SecretsListFrame
            label="Secrets"
            testId="environment-values"
            selectable={false}
          >
            {secrets.map((item) => {
              const key = rowKey(item);
              const open = expanded.has(key);
              return (
                <SecretRow
                  key={key}
                  ctx={ctx}
                  item={item}
                  expanded={open}
                  onToggle={() => setOpen(key, !open)}
                />
              );
            })}
          </SecretsListFrame>
        ) : null}
        {!secrets.length && waitingFor === null ? (
          <p className="text-ui-sm text-muted-foreground">No secrets.</p>
        ) : null}
      </ItemRead>
    </SettingsPanelShell>
  );
}
