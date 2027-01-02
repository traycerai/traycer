import { useState, useRef, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { environmentMutationKeys } from "@/lib/query-keys/environment-mutation-keys";
import {
  ConnectorScope,
  type ConnectorTrip as Trip,
} from "./scoped-connector-context";
import { sameOwner } from "@traycer/protocol/environment/directory";
import type {
  ConnectorInventory,
  ConnectorSetup,
  ShareScope,
} from "@traycer/protocol/environment/environment-settings";
import {
  connectorCallbackSchema,
  connectorSetupReturnSchema,
  connectorSetupSchema,
  connectorSetupStartSchema,
} from "@traycer/protocol/environment/settings-codecs";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  operationIdentity,
  scopedAuthn,
} from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLiveFlag } from "./configuration-source";
import {
  canReceive,
  singleEnvironment,
  retryConnectorOperation,
  definitiveRefusal,
  connectorPath,
  setupHeaders,
} from "./scoped-connector-intent";
import { ItemFailure } from "./item-sharing";
import { ConnectorAudience } from "./shared-item-actions";
import { SharingPicker } from "./sharing-picker";
import { canShare, itemsKey, supports, type ItemContext } from "./scoped-items";

interface Props {
  ctx: ItemContext;
  inventory: ConnectorInventory;
}
function maySetUp({ ctx, inventory }: Props, scope: ShareScope) {
  if (!canShare(ctx, scope)) return false;
  if (scope.kind === "includingFuture")
    return inventory.capabilities.includes("shareWithFuture");
  const ids =
    scope.kind === "fixed" ? scope.environmentIds : [scope.environmentId];
  return (
    ids.includes(ctx.home.id) && ids.every((id) => canReceive(inventory, id))
  );
}

async function beginSetup(
  ctx: ItemContext,
  cloud: EnvironmentCloud,
  payload: ConnectorSetup,
): Promise<Trip> {
  const { owner } = payload;
  const start = await scopedAuthn(cloud, ctx.identity, {
    path: connectorPath(owner) + "/setup",
    method: "scoped.connector.setup",
    payload,
    schema: connectorSetupStartSchema,
  });
  if (
    start.operationId !== payload.operationId ||
    start.environmentId !== ctx.home.id
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  const prepared = setupHeaders(cloud, start);
  return {
    start,
    cloud: {
      ...prepared,
      onOriginSignIn: () => {
        const { status, contextMetadata } = useAuthStore.getState();
        return (
          cloud.onOriginSignIn() &&
          status === "signed-in" &&
          contextMetadata?.directory === ctx.identity.directory &&
          contextMetadata.userId === ctx.identity.userId &&
          contextMetadata.actingEnvironmentId ===
            ctx.identity.actingEnvironmentId
        );
      },
    },
  };
}

async function finishSetup(ctx: ItemContext, { cloud, start }: Trip) {
  const owner = ctx.owner.owner;
  const { operationId } = start;
  const returned = await scopedAuthn(cloud, ctx.identity, {
    method: "scoped.connector.callback",
    path: connectorPath(owner) + "/callback",
    payload: connectorCallbackSchema.parse({ owner, operationId }),
    schema: connectorSetupReturnSchema,
  });
  if (
    !sameOwner(returned.owner, owner) ||
    returned.operationId !== operationId ||
    (returned.status !== "available" && returned.status !== "duplicate")
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
}

export function ConnectorSetupPanel(
  props: Props & { children: ReactNode; checking: boolean },
) {
  const { ctx, inventory } = props;
  const source = useEnvironmentCloud();
  const client = useQueryClient();
  const slot = useWriteSlot<"start">();
  const callbacks = useRef(new Set<string>());
  const [choosing, setChoosing] = useState(false);
  const current = useLiveFlag(ctx.writable && !props.checking);
  const [failure, setFailure] = useState(false);
  const [retries, setRetries] = useState<Trip[]>([]);
  const retry = retries.at(0);
  const [scopeVersion, newVersion] = useState(0);
  const [scope, setScope] = useState<ShareScope>({
    kind: "here",
    environmentId: ctx.home.id,
  });
  const pending = useRef<ConnectorSetup | null>(null);
  const reserve = useMutation({
    mutationKey: environmentMutationKeys.connectorServiceWrite(),
    mutationFn: async ({
      origin,
      payload,
    }: {
      origin: EnvironmentCloud;
      payload: ConnectorSetup;
    }) => {
      const previous = pending.current;
      const request = await retryConnectorOperation(
        origin,
        ctx,
        previous,
        payload,
      );
      pending.current = request;
      try {
        const trip = await beginSetup(ctx, origin, request);
        pending.current = null;
        return trip;
      } catch (error) {
        if (!previous && definitiveRefusal(error)) pending.current = null;
        throw error;
      }
    },
    retry: false,
    gcTime: 0,
  });
  const callback = useMutation({
    mutationKey: environmentMutationKeys.connectorReturn(),
    mutationFn: (trip: Trip) => finishSetup(ctx, trip),
    retry: false,
    gcTime: 0,
  });
  const finish = async (trip: Trip) => {
    const operationId = trip.start.operationId;
    if (callbacks.current.has(operationId)) return;
    callbacks.current.add(operationId);
    const clear = () =>
      setRetries((list) =>
        list.filter((t) => t.start.operationId !== operationId),
      );
    try {
      await callback.mutateAsync(trip);
      setFailure(false);
      clear();
    } catch (error) {
      setFailure(true);
      if (
        trip.cloud.onOriginSignIn() &&
        error instanceof EnvironmentCloudError &&
        (error.kind === "unavailable" || error.kind === "no_response")
      ) {
        setRetries((list) => (list.includes(trip) ? list : [...list, trip]));
      } else clear();
    }
    callbacks.current.delete(operationId);
    await client.invalidateQueries({ queryKey: itemsKey(ctx) });
  };
  const enabled =
    supports(ctx, "scoped.connector.setup") &&
    supports(ctx, "scoped.connector.callback") &&
    maySetUp(props, { kind: "here", environmentId: ctx.home.id });
  const clearChoice = () => {
    setScope({ kind: "here", environmentId: ctx.home.id });
    newVersion((v) => v + 1);
  };
  const prepare = async (
    provider: string,
    origin: EnvironmentCloud | null,
    sourceKind: "form" | "connect",
  ) => {
    if (
      !current() ||
      !enabled ||
      choosing ||
      retry ||
      !maySetUp(props, scope) ||
      (singleEnvironment(inventory, provider) &&
        (scope.kind === "includingFuture" ||
          (scope.kind === "fixed" && scope.environmentIds.length !== 1)))
    ) {
      setFailure(true);
      return null;
    }
    const release = slot.take("start");
    if (!release) return null;
    const start = async () => {
      setFailure(false);
      const payload = connectorSetupSchema.parse({
        ...operationIdentity(ctx.identity, ctx.owner),
        owner: ctx.owner.owner,
        expectedDirectoryRevision: ctx.target.directoryRevision,
        originEnvironmentId: ctx.home.id,
        provider,
        scope:
          scope.kind === "here"
            ? { kind: "fixed", environmentIds: [ctx.home.id] }
            : scope,
      });
      const trip = await reserve.mutateAsync({
        origin: origin ?? openCloud(source),
        payload,
      });
      if (!current() || !trip.cloud.onOriginSignIn()) return null;
      // A pasted URL can turn out to be a catalogue service. Reserve the
      // service separately with the same selection before closing the form.
      if (sourceKind === "connect") clearChoice();
      return trip;
    };
    return start()
      .catch(() => {
        setFailure(true);
        return null;
      })
      .finally(release);
  };
  const busy = slot.holder !== null || retry !== undefined || props.checking;
  const selected =
    scope.kind === "fixed" ? new Set(scope.environmentIds) : null;
  const picker = enabled ? (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <SharingPicker
        key={scopeVersion}
        ctx={ctx}
        initial={scope}
        currentIds={
          scope.kind === "fixed" ? scope.environmentIds : [ctx.home.id]
        }
        busy={busy}
        canChoose={(id) =>
          canReceive(inventory, id) &&
          canShare(ctx, { kind: "here", environmentId: id })
        }
        futureAllowed={maySetUp(props, { kind: "includingFuture" })}
        detail={{ every: <ConnectorAudience every />, limited: null }}
        review={null}
        button="Apply"
        onOpen={() => setChoosing(true)}
        onCancel={() => setChoosing(false)}
        onSubmit={(next) => {
          setScope(next);
          setChoosing(false);
          newVersion((v) => v + 1);
        }}
      />
      {selected ? (
        <span className="text-ui-xs text-muted-foreground">
          {ctx.homes
            .filter((home) => selected.has(home.id))
            .map((home) => home.name)
            .join(", ")}
        </span>
      ) : null}
    </div>
  ) : null;
  return (
    <ConnectorScope
      value={{
        ctx,
        inventory,
        picker,
        prepare: (provider, origin) => prepare(provider, origin, "connect"),
        openCustom: () => prepare("custom", null, "form"),
        clearChoice,
        finish,
      }}
    >
      {failure || retry ? (
        <ItemFailure retry={retry ? () => void finish(retry) : null} />
      ) : null}
      {props.children}
    </ConnectorScope>
  );
}
