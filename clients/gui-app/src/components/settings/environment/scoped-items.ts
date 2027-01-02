import { use, useState } from "react";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import { ItemUndoContext } from "./item-undo-context";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  sameOwner,
  type DirectoryPage,
  type EnvironmentVersion,
} from "@traycer/protocol/environment/directory";
import {
  dispatchScoped,
  type ScopedMethod,
} from "@traycer/protocol/environment/compatibility";
import {
  settingListSchema,
  settingPreviewRequestSchema,
  settingPreviewResultSchema,
  settingCommitRequestSchema,
} from "@traycer/protocol/environment/settings-codecs";
import type {
  SignInAuthorization,
  SettingPreviewRequest,
  SettingPreviewResult,
  SettingSource,
  ShareScope,
} from "@traycer/protocol/environment/environment-settings";
import { operationOutcomeSchema } from "@traycer/protocol/environment/operation-codecs";
import {
  environmentPath,
  SETTINGS_REFUSED_MESSAGE,
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  operationIdentity,
  scopedIdentity,
  scopedAuthn,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useConfigurationSource } from "./configuration-source";
import {
  itemScope,
  validateItemPreview,
  type Item,
} from "./scoped-item-intent";

type Owner = DirectoryPage["owners"][number];
export interface ItemContext {
  identity: DirectoryIdentity;
  owner: Owner;
  home: JoinedEnvironment;
  target: EnvironmentVersion;
  homes: JoinedEnvironment[];
  writable: boolean;
}
export function useItemContext(): ItemContext | "blocked" | null {
  const source = useConfigurationSource();
  const metadata = useAuthStore((state) => state.contextMetadata);
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const teams = useAuthStore((state) => state.shareableTeams);
  if (
    source.kind === "host" ||
    !(metadata?.directory || metadata?.scopedMethods?.size)
  )
    return null;
  const identity = scopedIdentity(metadata);
  if (!identity || !signedIn) return "blocked";
  const { directory, userId } = identity;
  const entry = directory.authorized.find(
    (row) => row.environmentId === source.environmentId,
  );
  if (!entry?.capabilities.includes("readSettings")) return "blocked";
  const owner = directory.owners.find((row) =>
    sameOwner(row.owner, entry.owner),
  );
  const group = entry.owner;
  const homes = authorizedHomes(directory, teams, userId).filter((row) =>
    group.kind === "team"
      ? !row.personal && group.teamId === row.ownerId
      : row.personal && group.userId === row.ownerId,
  );
  const home = homes.find((row) => row.id === source.environmentId);
  if (!owner || !home) return "blocked";
  const {
    environmentId,
    generation,
    directoryRevision,
    rosterRevision,
    audienceRevision,
    accessRevision,
  } = entry;
  const target = {
    owner: entry.owner,
    environmentId,
    generation,
    directoryRevision,
    rosterRevision,
    audienceRevision,
    accessRevision,
  };
  return {
    identity,
    owner,
    home,
    target,
    homes,
    writable: !source.transportReadOnly,
  };
}

export function supports(ctx: ItemContext, method: ScopedMethod) {
  return (
    dispatchScoped(
      method,
      ctx.identity.scopedMethods ?? new Map(),
      method,
      () => true,
    ) === true
  );
}
export function itemVisit(ctx: ItemContext) {
  const { userId, actingEnvironmentId } = ctx.identity;
  return JSON.stringify([
    userId,
    actingEnvironmentId,
    ctx.owner.seatId,
    ctx.target,
    ctx.home.capabilities,
    ctx.homes.map((row) => [row.id, row.capabilities]),
    ctx.owner.capabilities,
    ctx.writable,
  ]);
}
export const itemsKey = (ctx: ItemContext) =>
  [
    "scoped-items",
    ctx.identity.userId,
    ctx.identity.actingEnvironmentId,
  ] as const;
function path(ctx: ItemContext) {
  return environmentPath(ctx.home.id) + "/settings";
}

export function readItems(cloud: EnvironmentCloud, ctx: ItemContext) {
  return scopedAuthn(cloud, ctx.identity, {
    path: path(ctx),
    method: "scoped.item.list",
    schema: settingListSchema,
  });
}

export function useItems(ctx: ItemContext) {
  const source = useEnvironmentCloud();
  const enabled = source !== null && supports(ctx, "scoped.item.list");
  const queryFn = () => readItems(openCloud(source), ctx);
  return useQuery(
    queryOptions({
      queryKey: [...itemsKey(ctx), itemVisit(ctx), enabled],
      queryFn,
      enabled,
      gcTime: 0,
      retry: false,
      meta: signInReadMeta(ctx.identity.userId, null),
    }),
  );
}

export function canShare(ctx: ItemContext, scope: ShareScope) {
  if (!ctx.writable || !ctx.home.capabilities.includes("shareFrom"))
    return false;
  if (scope.kind === "includingFuture")
    return ctx.owner.capabilities.includes("shareWithFuture");
  const ids =
    scope.kind === "fixed" ? scope.environmentIds : [scope.environmentId];
  return ids.every((id) =>
    ctx.homes.some(
      (home) => home.id === id && home.capabilities.includes("shareInto"),
    ),
  );
}

type Action = "share" | "onlyHere" | "follow" | "remove" | "replace" | "retire";
interface Intent {
  inverseOf?: string;
  action: Action;
  scope: ShareScope;
}
export interface Reviewed {
  action: Action;
  request: SettingPreviewRequest;
  result: SettingPreviewResult;
}

function onlyHere(ctx: ItemContext, scope: SettingSource["scope"]) {
  return scope.kind === "here" && scope.environmentId === ctx.home.id;
}
function canRetireEverywhere(ctx: ItemContext, item: Item) {
  return (
    item.kind === "managed_profile" &&
    ctx.owner.capabilities.includes("retireEverywhere")
  );
}
function canRetireLocal(ctx: ItemContext, item: Item, scope: ShareScope) {
  // A fixed scope may hide other recipients, even when only this home is listed.
  return (
    (item.kind === "secret" || item.kind === "managed_profile") &&
    item.state === "following" &&
    onlyHere(ctx, scope) &&
    ctx.home.capabilities.includes("changeSettings") &&
    ctx.home.capabilities.includes("disconnectHere") &&
    (!item.source || onlyHere(ctx, item.source.scope))
  );
}
function permitted(
  ctx: ItemContext,
  item: Item,
  { action, scope, inverseOf }: Intent,
) {
  const local = onlyHere(ctx, scope);
  const change = ctx.home.capabilities.includes("changeSettings");
  switch (action) {
    case "share":
      return (
        canShare(ctx, scope) && canShare(ctx, itemScope(item, ctx.home.id))
      );
    case "retire":
      return canRetireLocal(ctx, item, scope) || canRetireEverywhere(ctx, item);
    case "replace":
      return change && canShare(ctx, scope);
    case "remove":
      return (
        local && change && ctx.home.capabilities.includes("disconnectHere")
      );
    case "onlyHere":
      return local && change;
    case "follow":
      // An inverse is bound to the previous source scope, even though
      // only the current exception rejoins it.
      return (
        change && (local || (Boolean(inverseOf) && item.state === "exception"))
      );
  }
}

function requestFor(ctx: ItemContext, item: Item, intent: Intent) {
  if (!ctx.writable || !permitted(ctx, item, intent))
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  const { kind, key, os, itemRevision } = item;
  const operation = {
    ...operationIdentity(ctx.identity, ctx.owner),
    target: ctx.target,
  };
  return settingPreviewRequestSchema.parse({
    operation,
    kind,
    key,
    os,
    itemRevision,
    ...intent,
  });
}

export async function prepareItem(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  item: Item,
  intent: Intent,
): Promise<Reviewed> {
  const request = requestFor(ctx, item, intent);
  const result = await scopedAuthn(cloud, ctx.identity, {
    method: "scoped.item.preview",
    path: path(ctx) + "/preview",
    payload: request,
    schema: settingPreviewResultSchema,
  });
  validateItemPreview(request, result);
  const source = item.source;
  const reviewed = result.preview.source;
  if (
    source &&
    (reviewed.sourceId !== source.sourceId ||
      reviewed.kind !== source.kind ||
      reviewed.version !== source.version ||
      reviewed.scopeGeneration !== source.scopeGeneration)
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  return { request, result, action: intent.action };
}

export function useCurrentReach(ctx: ItemContext, item: Item) {
  const source = useEnvironmentCloud();
  const scope = itemScope(item, ctx.home.id);
  const retire = canRetireEverywhere(ctx, item);
  const replace =
    item.kind === "secret" &&
    scope.kind !== "here" &&
    ctx.home.capabilities.includes("changeSettings");
  let action: Action = "share";
  if (retire) action = "retire";
  if (replace) action = "replace";
  const enabled = Boolean(
    source &&
    ctx.writable &&
    item.source &&
    !(item.kind === "managed_profile" && scope.kind === "here") &&
    item.state === "following" &&
    (retire || canShare(ctx, scope)) &&
    supports(ctx, "scoped.item.preview"),
  );
  const queryFn = () =>
    prepareItem(openCloud(source), ctx, item, {
      action,
      scope,
    });
  return useQuery(
    queryOptions({
      queryKey: [...itemsKey(ctx), itemVisit(ctx), item, action, enabled],
      enabled,
      queryFn,
      retry: false,
      gcTime: 0,
      meta: signInReadMeta(ctx.identity.userId, null),
    }),
  );
}

class AwaitingReceipt extends Error {
  constructor(readonly review: Reviewed) {
    super(SETTINGS_REFUSED_MESSAGE);
  }
}
async function status(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  review: Reviewed,
) {
  const { operationId } = review.request.operation;
  const payload = { operationId };
  const answer = await scopedAuthn(cloud, ctx.identity, {
    method: "scoped.item.status",
    path: path(ctx) + "/status",
    payload,
    schema: operationOutcomeSchema,
  }).catch(() => null);
  if (
    !answer ||
    answer.operationId !== operationId ||
    answer.kind === "unknown" ||
    answer.kind === "pending" ||
    answer.kind === "pendingRecovery"
  )
    throw new AwaitingReceipt(review);
  if (answer.kind !== "applied") throw new Error(SETTINGS_REFUSED_MESSAGE);
}

export async function commitItem(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  review: Reviewed,
  value: string | null | SignInAuthorization | undefined,
) {
  const { request, result } = review;
  validateItemPreview(request, result);
  const { operationId } = request.operation;
  const body = { ...request, previewRef: result.previewRef };
  const material =
    typeof value === "string" || value === null
      ? { value }
      : { signInAuthorization: value };
  const payload = settingCommitRequestSchema.parse(
    value === undefined ? body : { ...body, ...material },
  );
  const outcome = await scopedAuthn(cloud, ctx.identity, {
    method: "scoped.item.commit",
    path: path(ctx) + "/commit",
    payload,
    schema: operationOutcomeSchema,
  }).catch((error: unknown) => {
    if (
      error instanceof EnvironmentCloudError &&
      error.kind !== "unavailable" &&
      error.kind !== "no_response"
    )
      throw error;
    return null;
  });
  if (
    !outcome ||
    outcome.operationId !== operationId ||
    outcome.kind === "unknown" ||
    outcome.kind === "pending" ||
    outcome.kind === "pendingRecovery"
  )
    return status(cloud, ctx, review);
  if (outcome.kind !== "applied") throw new Error(SETTINGS_REFUSED_MESSAGE);
}

export function canWriteItems(ctx: ItemContext) {
  return (
    ctx.writable &&
    supports(ctx, "scoped.item.preview") &&
    supports(ctx, "scoped.item.commit") &&
    supports(ctx, "scoped.item.status")
  );
}
async function prepareChange(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  item: Item,
  intent: Intent,
) {
  if (
    intent.action === "remove" &&
    !intent.inverseOf &&
    canRetireLocal(ctx, item, intent.scope)
  ) {
    try {
      return await prepareItem(cloud, ctx, item, {
        action: "retire",
        scope: intent.scope,
      });
    } catch (error) {
      // Older services require owner-wide authority even for a local
      // credential. A refusal needs a fresh remove-here preview and receipt.
      if (
        !(error instanceof EnvironmentCloudError) ||
        (error.kind !== "forbidden" &&
          error.kind !== "refused" &&
          error.kind !== "invalid")
      )
        throw error;
    }
  }
  return prepareItem(cloud, ctx, item, intent);
}

export function useItemWrite(ctx: ItemContext, item: Item) {
  const source = useEnvironmentCloud();
  const client = useQueryClient();
  const slot = useWriteSlot<"review" | "commit">();
  const [error, setError] = useState(false);
  const offerUndo = use(ItemUndoContext);
  const [pending, setPending] = useState<Reviewed | null>(null);
  const [review, setReview] = useState<Reviewed | null>(null);
  const [revision, setRevision] = useState(0);
  const enabled = canWriteItems(ctx);
  const reviewChange = (intent: Intent) => {
    if (!enabled || pending || !permitted(ctx, item, intent)) return;
    const release = slot.take("review");
    if (!release) return;
    setError(false);
    const loadReview = async () =>
      prepareChange(openCloud(source), ctx, item, intent);
    void loadReview()
      .then(setReview, () => setError(true))
      .finally(release);
  };
  // Credential values stay in this press's closure, never mutation variables,
  // preview bodies, query keys, persisted drafts or retry state.
  const save = async (
    intent: Intent | Reviewed | null,
    value: string | null | SignInAuthorization | undefined,
  ): Promise<boolean> => {
    if (!enabled) return false;
    const release = slot.take("commit");
    if (!release) return false;
    setError(false);
    const perform = async () => {
      const cloud = openCloud(source);
      if (pending) {
        await status(cloud, ctx, pending);
        offerUndo?.(cloud, ctx, pending);
      } else if (intent) {
        const input =
          "request" in intent
            ? intent
            : await prepareChange(cloud, ctx, item, intent);
        const { request } = input;
        if (
          request.action !== input.action ||
          !permitted(ctx, item, { ...request, action: input.action }) ||
          request.kind !== item.kind ||
          request.os !== item.os ||
          request.key !== item.key ||
          request.itemRevision !== item.itemRevision
        )
          throw new Error(SETTINGS_REFUSED_MESSAGE);
        await commitItem(cloud, ctx, input, value);
        offerUndo?.(cloud, ctx, input);
      } else return false;
      setPending(null);
      setReview(null);
      setRevision((n) => n + 1);
      await client.invalidateQueries({ queryKey: itemsKey(ctx) });
      if (item.kind === "variable" || item.kind === "env_override")
        await refreshReadsAfterItemWrite(client, ctx.home.id, true, ITEM_READS);
      return true;
    };
    return perform()
      .catch((reason: unknown) => {
        setError(true);
        setPending(reason instanceof AwaitingReceipt ? reason.review : null);
        setReview(null);
        return false;
      })
      .finally(release);
  };
  return {
    enabled,
    locked: !enabled || slot.holder !== null || pending !== null,
    error,
    review,
    reviewChange,
    reviewScope: (scope: ShareScope) =>
      reviewChange({ action: "share", scope }),
    cancel: () => setReview(null),
    save,
    revision,
    busy: slot.holder !== null,
    retry: pending ? () => void save(null, undefined) : null,
  };
}
