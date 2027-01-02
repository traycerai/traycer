import { botCount } from "./connector-list-model";
import { sameOwner } from "@traycer/protocol/environment/directory";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { useRef, useState, type ReactNode } from "react";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { environmentMutationKeys } from "@/lib/query-keys/environment-mutation-keys";
import { environmentQueryKeys } from "@/lib/query-keys/environment-query-keys";
import {
  useMutation,
  useQuery,
  queryOptions,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  ConnectorInventory,
  ConnectorScopeChange,
  ConnectorRetire,
  ShareScope,
} from "@traycer/protocol/environment/environment-settings";
import {
  connectorInventorySchema,
  connectorRetireSchema,
  connectorScopeChangeSchema,
} from "@traycer/protocol/environment/settings-codecs";
import {
  operationIdentity,
  scopedAuthn,
} from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { useHostBinding } from "@/lib/host";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import { refreshConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { MCP_SERVER_READS } from "@/hooks/environment/team/use-mcp-servers";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

import {
  ConnectorRowPanel,
  ConnectorRowHead,
  ConnectorStatus,
} from "./connector-list-row";
import {
  ConnectorAudience,
  ConnectorDisconnectActions,
} from "./shared-item-actions";
import { ItemFailure, ItemRead } from "./item-sharing";
import { ConnectorSetupPanel } from "./scoped-connector-setup";
import {
  addConnectorHere,
  canReceive,
  retryConnectorOperation,
  definitiveRefusal,
  singleEnvironment,
  connectorPath,
} from "./scoped-connector-intent";
import { SharingPicker } from "./sharing-picker";
import {
  connectorAddress,
  connectorChange,
  verifyInventory,
  type Installation,
} from "./scoped-item-intent";
import {
  itemsKey,
  itemVisit,
  supports,
  type ItemContext,
} from "./scoped-items";

const botNames = new Intl.ListFormat("en-GB");

interface RowProps {
  ctx: ItemContext;
  inventory: ConnectorInventory;
  row: Installation;
}

function scopeChange(
  { ctx, inventory, row }: RowProps,
  scope: ShareScope,
): ConnectorScopeChange {
  const base = connectorAddress(
    operationIdentity(ctx.identity, ctx.owner),
    inventory,
    row,
  );
  if (scope.kind === "includingFuture")
    return { ...base, kind: "includingFuture" };
  const ids = scope.kind === "here" ? [ctx.home.id] : scope.environmentIds;
  const previous = row.usedIn.map((destination) => destination.environmentId);
  const selected = new Set(ids);
  const original = new Set(previous);
  const add = ids.filter((id) => !original.has(id));
  const remove = previous.filter((id) => !selected.has(id));
  return { ...base, kind: "fixed", add, remove };
}

function verifyChange(ctx: ItemContext, result: ConnectorInventory) {
  if (
    result.environmentId !== null ||
    !sameOwner(result.owner, ctx.target.owner) ||
    result.directoryRevision !== ctx.target.directoryRevision
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
}

function useConnectorChange(props: RowProps) {
  const { ctx, inventory, row } = props;
  const source = useEnvironmentCloud();
  const client = useQueryClient();
  const pending = useRef<ConnectorRetire | ConnectorScopeChange | null>(null);
  const [confirm, setConfirm] = useState(false);
  const slot = useWriteSlot<"change">();
  const mutation = useMutation({
    mutationKey: environmentMutationKeys.connectorServiceWrite(),
    retry: false,
    gcTime: 0,
    mutationFn: async (change: ConnectorScopeChange | null) => {
      const cloud = openCloud(source);
      const address =
        change ??
        connectorAddress(
          operationIdentity(ctx.identity, ctx.owner),
          inventory,
          row,
        );
      const payload = change
        ? connectorScopeChangeSchema.parse(change)
        : connectorRetireSchema.parse(address);
      const previous = pending.current;
      const attempt = await retryConnectorOperation(
        cloud,
        ctx,
        previous,
        payload,
      );
      pending.current = attempt;
      try {
        const result = await scopedAuthn(cloud, ctx.identity, {
          method: change
            ? "scoped.connector.changeScope"
            : "scoped.connector.retire",
          path:
            connectorPath(ctx.owner.owner) +
            (change ? "/change-scope" : "/retire"),
          payload: attempt,
          schema: connectorInventorySchema,
        });
        verifyChange(ctx, result);
        pending.current = null;
        setConfirm(false);
      } catch (error) {
        if (!previous && definitiveRefusal(error)) pending.current = null;
        throw error;
      }
    },
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: itemsKey(ctx) }),
        client.invalidateQueries(
          connectorServicesViewerFilter(ctx.identity.userId),
        ),
        refreshConfigurationReads(client, ctx.home.id, MCP_SERVER_READS),
        invalidateBotConnectorSettings(client),
      ]);
    },
  });
  const write = (change: ConnectorScopeChange | null) => {
    const release = slot.take("change");
    if (!release) return;
    void mutation
      .mutateAsync(change)
      .catch(() => undefined)
      .finally(release);
  };
  return {
    error: mutation.isError,
    confirm,
    setConfirm,
    write,
    busy: slot.holder !== null,
  };
}

function mayChoose({ ctx, inventory }: RowProps, id: string) {
  return (
    ctx.homes.some(
      (home) => home.id === id && home.capabilities.includes("shareInto"),
    ) && canReceive(inventory, id)
  );
}

function ConnectorSharing({
  props,
  save,
  busy,
}: {
  props: RowProps;
  save: (scope: ShareScope) => void;
  busy: boolean;
}) {
  const { ctx, inventory, row } = props;
  const [pickerVersion, closePicker] = useState(0);
  const ids = row.usedIn.map((entry) => entry.environmentId);
  const future =
    ctx.owner.capabilities.includes("shareWithFuture") &&
    inventory.capabilities.includes("shareWithFuture");
  const broad = row.scope === "includingFuture";
  const initial: ShareScope = broad
    ? { kind: "includingFuture" }
    : { kind: "fixed", environmentIds: ids };
  if (singleEnvironment(inventory, row.provider) || (broad && !future))
    return <ConnectorAudience every={broad} />;

  // Narrowing an all-environments policy requires rights on the places
  // kept. Editing a fixed list requires rights on the places removed too.
  const editable = ids.filter((id) => mayChoose(props, id));
  const canSelect =
    broad ||
    (row.capabilities.includes("shareFrom") &&
      ctx.home.capabilities.includes("shareFrom") &&
      editable.length === ids.length);
  if (!canSelect && !future) return <ConnectorAudience every={broad} />;
  return (
    <SharingPicker
      key={pickerVersion}
      ctx={ctx}
      initial={initial}
      currentIds={broad ? editable : ids}
      busy={busy}
      canChoose={(id) => canSelect && mayChoose(props, id)}
      futureAllowed={future}
      onSubmit={(scope) => {
        if (
          scope.kind === "includingFuture" &&
          row.scope === "includingFuture"
        ) {
          // Confirming the same policy must not restore local exclusions.
          closePicker((version) => version + 1);
          return;
        }
        save(scope);
      }}
      onCancel={() => undefined}
      detail={{
        every: <ConnectorAudience every />,
        limited: <ConnectorAudience every={false} />,
      }}
      review={null}
      button="Apply"
    />
  );
}

export function AvailableConnector(props: RowProps) {
  const { ctx, inventory, row } = props;
  const change = useConnectorChange(props);
  const connect = () =>
    change.write(
      addConnectorHere(
        operationIdentity(ctx.identity, ctx.owner),
        inventory,
        row.installationId,
        ctx.target,
      ),
    );
  return (
    <>
      <ConnectorRowHead
        name={row.name}
        catalogueId={row.provider}
        wraps={false}
        status={row.accountLabel}
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={change.busy}
            onClick={connect}
          >
            Connect
          </Button>
        }
      />
      {change.error ? <ItemFailure retry={null} /> : null}
    </>
  );
}

function disconnectRights({ ctx, inventory, row }: RowProps) {
  const local = row.usedIn.find((home) => home.environmentId === ctx.home.id);
  const canChange =
    ctx.writable && supports(ctx, "scoped.connector.changeScope");
  const here =
    canChange &&
    local?.capabilities.includes("disconnectHere") &&
    ctx.home.capabilities.includes("disconnectHere");
  const retire =
    ctx.writable &&
    supports(ctx, "scoped.connector.retire") &&
    inventory.capabilities.includes("retireEverywhere") &&
    row.capabilities.includes("retireEverywhere") &&
    (row.scope === "includingFuture" ||
      row.usedIn.every(
        (place) =>
          place.capabilities.includes("disconnectHere") &&
          inventory.destinations.some(
            (item) =>
              item.environmentId === place.environmentId &&
              item.capabilities.includes("disconnectHere"),
          ) &&
          ctx.homes.some(
            (home) =>
              home.id === place.environmentId &&
              home.capabilities.includes("disconnectHere"),
          ),
      )) &&
    ctx.owner.capabilities.includes("retireEverywhere");
  return { canChange, here, retire };
}

function disconnectImpact({
  ctx,
  row,
  usage,
}: RowProps & { usage: ConnectorUsageRead }) {
  if (!usage || usage === "loading" || usage.environmentId !== ctx.home.id)
    return null;
  const install = usage.installs.find(
    (item) =>
      item.provider === row.provider && item.installKey === row.installationId,
  );
  if (!install) return null;
  const local =
    install.complete &&
    !install.moreBots &&
    !install.more &&
    !usage.unnamedBots?.[install.provider]
      ? install.bots.map((bot) => bot.title)
      : [];
  const preview = install.affectedBots;
  return { local, preview };
}

function RetirementDetails(props: RowProps & { usage: ConnectorUsageRead }) {
  const { ctx, row } = props;
  const preview = disconnectImpact(props)?.preview;
  const places = row.usedIn.filter((place) =>
    ctx.homes.some((home) => home.id === place.environmentId),
  );
  const named = places.map((place) => ({
    ...place,
    names:
      preview?.visible.find(
        (entry) => entry.environmentId === place.environmentId,
      )?.names ?? [],
  }));
  return (
    <DialogDescription className="grid gap-1 wrap-anywhere">
      <span>{row.name}</span>
      {named.map((place) => (
        <span key={place.environmentId}>
          {place.name}
          {place.names.length ? " · " + botNames.format(place.names) : null}
        </span>
      ))}
      {preview && preview.hiddenCount > 0 ? (
        <span>
          {botCount(
            preview.hiddenCount,
            named.some((place) => place.names.length > 0),
          )}
        </span>
      ) : null}
    </DialogDescription>
  );
}

export function Connector(
  props: RowProps & { heading: boolean; usage: ConnectorUsageRead },
) {
  const { ctx, row, inventory } = props;
  const change = useConnectorChange(props);
  const { canChange, here, retire } = disconnectRights(props);
  const remove = () =>
    void change.write(
      connectorChange(
        operationIdentity(ctx.identity, ctx.owner),
        inventory,
        row.installationId,
        ctx.target,
      ),
    );
  const names = row.usedIn.map((entry) => entry.name).join(", ");
  const affected = ctx.homes
    .filter((home) =>
      row.usedIn.some((place) => place.environmentId === home.id),
    )
    .map((home) => ({ home }));
  const bots = disconnectImpact(props)?.local ?? [];
  return (
    <>
      {props.heading ? (
        <ConnectorRowHead
          name={row.name}
          catalogueId={row.provider}
          wraps={false}
          actions={null}
          status={
            <ConnectorStatus
              name={row.name}
              tone="done"
              line={
                row.accountLabel
                  ? "Connected · " + row.accountLabel
                  : "Connected"
              }
            >
              {null}
            </ConnectorStatus>
          }
        />
      ) : null}
      <ConnectorRowPanel>
        {canChange ? (
          <ConnectorSharing
            props={props}
            busy={change.busy}
            save={(scope) => change.write(scopeChange(props, scope))}
          />
        ) : (
          <ConnectorAudience every={row.scope === "includingFuture"} />
        )}
      </ConnectorRowPanel>
      <ConnectorDisconnectActions
        busy={change.busy}
        home={ctx.home}
        affected={affected}
        hereEffect={
          bots.length
            ? botNames.format(bots) +
              (bots.length === 1
                ? " stops listening here."
                : " stop listening here.")
            : row.name
        }
        allEffect={names}
        ownerRetire={retire}
        disconnectHere={here ? remove : null}
        disconnectEverywhere={retire ? () => change.setConfirm(true) : null}
      />
      {change.error ? <ItemFailure retry={null} /> : null}
      <Dialog open={change.confirm} onOpenChange={change.setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect everywhere</DialogTitle>
            <RetirementDetails {...props} />
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={change.busy}
              onClick={() => change.setConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!retire || change.busy}
              onClick={() => void change.write(null)}
            >
              Disconnect everywhere
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ScopedConnectors({
  ctx,
  children,
}: {
  ctx: ItemContext;
  children: ReactNode;
}) {
  const source = useEnvironmentCloud();
  const released =
    !supports(ctx, "scoped.connector.inventory") ||
    (ctx.home.personal && ctx.home.isDefault && ctx.owner.total === 1);
  const enabled = source !== null && !released;
  const auth = useHostBinding()?.auth;
  const client = useQueryClient();
  const queryKey = environmentQueryKeys.connectorInventory(
    itemsKey(ctx),
    itemVisit(ctx),
    enabled,
  );
  const refreshDirectory = async () => {
    if (!auth) return;
    await client.fetchQuery(
      queryOptions({
        queryKey: [...queryKey, "directory"],
        queryFn: () => auth.revalidateEnvironmentDirectory(),
        retry: false,
        gcTime: 0,
        meta: signInReadMeta(ctx.identity.userId, null),
      }),
    );
  };
  const queryFn = async () => {
    const result = await scopedAuthn(openCloud(source), ctx.identity, {
      method: "scoped.connector.inventory",
      path:
        connectorPath(ctx.owner.owner) +
        "?environmentId=" +
        encodeURIComponent(ctx.home.id),
      schema: connectorInventorySchema,
    });
    // A rename elsewhere can advance the owner's directory between visits.
    // The new itemVisit mounts its own read with the refreshed rights.
    if (
      sameOwner(result.owner, ctx.target.owner) &&
      result.environmentId === ctx.target.environmentId &&
      BigInt(result.directoryRevision) > BigInt(ctx.target.directoryRevision)
    )
      await refreshDirectory();
    return verifyInventory(result, ctx.target);
  };
  const retry = async () => {
    await refreshDirectory().catch(() => undefined);
    // A changed visit already started its own request.
    await client.refetchQueries({ queryKey, exact: true, type: "active" });
  };
  const query = useQuery(
    queryOptions({
      queryKey,
      queryFn,
      enabled,
      gcTime: 0,
      retry: false,
      meta: signInReadMeta(ctx.identity.userId, null),
    }),
  );
  if (released) return children;
  const inventory = query.data;
  return (
    <ItemRead
      failed={!enabled || query.isError}
      busy={query.isPending}
      retry={() => void retry()}
    >
      {inventory ? (
        <ConnectorSetupPanel
          ctx={ctx}
          inventory={inventory}
          checking={query.isFetching}
        >
          {children}
        </ConnectorSetupPanel>
      ) : null}
    </ItemRead>
  );
}
