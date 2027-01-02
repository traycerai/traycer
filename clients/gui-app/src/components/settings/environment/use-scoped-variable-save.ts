import { use } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import { configurationVariableValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItemWrite } from "./configuration-item-writes";
import { ItemUndoContext } from "./item-undo-context";
import {
  type ItemContext,
  canWriteItems,
  commitItem,
  itemsKey,
  prepareItem,
  readItems,
  supports,
  useItemContext,
} from "./scoped-items";
import { type Item, localValueAction } from "./scoped-item-intent";

export interface SharedVariableEdit {
  ctx: ItemContext;
  item: Item;
  value: string | null;
}

export function useScopedVariableSave() {
  const ctx = useItemContext();
  const source = useEnvironmentCloud();
  const client = useQueryClient();
  const offerUndo = use(ItemUndoContext);

  if (!ctx || (ctx !== "blocked" && !supports(ctx, "scoped.item.list")))
    return null;
  return async (
    write: ConfigurationItemWrite,
    key: string,
    revision: number | null,
    origin: EnvironmentCloud | null,
  ) => {
    if (
      ctx === "blocked" ||
      !ctx.writable ||
      !ctx.home.capabilities.includes("changeSettings")
    )
      throw new Error(SETTINGS_REFUSED_MESSAGE);

    const cloud = origin ?? openCloud(source);
    const { items } = await readItems(cloud, ctx);
    const item = items.find(
      (row) =>
        row.kind === write.kind &&
        row.key === key &&
        row.os === (write.os ?? "any"),
    );
    // Native rows still use their revisioned put. A promoted row stays
    // promoted when Undo restores its original one-environment scope.
    const refresh = () => client.invalidateQueries({ queryKey: itemsKey(ctx) });
    if (item?.source === null)
      return { kind: "native" as const, cloud, refresh };
    if (
      !item ||
      item.state === "absent" ||
      item.itemRevision !== String(revision) ||
      !canWriteItems(ctx)
    )
      throw new Error(SETTINGS_REFUSED_MESSAGE);

    const { value } = configurationVariableValueSchema.parse(write.value);

    if (item.state === "following" && item.source.scope.kind !== "here") {
      return { kind: "review" as const, edit: { ctx, item, value } };
    }

    const review = await prepareItem(cloud, ctx, item, {
      action: localValueAction(item),
      scope: { kind: "here", environmentId: ctx.home.id },
    });
    await commitItem(cloud, ctx, review, value);
    if (write.kind === "variable") offerUndo?.(cloud, ctx, review);
    await Promise.all([
      refresh(),
      refreshReadsAfterItemWrite(client, ctx.home.id, true, ITEM_READS),
    ]);
    return { kind: "saved" as const };
  };
}
