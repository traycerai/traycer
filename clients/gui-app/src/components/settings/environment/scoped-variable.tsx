import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { ItemSharing, ItemFailure, ReachPreview } from "./item-sharing";
import {
  itemVisit,
  useItemContext,
  useItems,
  useItemWrite,
  type ItemContext,
} from "./scoped-items";
import type { Item } from "./scoped-item-intent";

export function VariableSharing({ entry }: { entry: ConfigurationItem }) {
  const ctx = useItemContext();
  if (!ctx || ctx === "blocked" || !ctx.home.capabilities.includes("shareFrom"))
    return null;
  return <Variable key={itemVisit(ctx)} ctx={ctx} entry={entry} />;
}
function Variable({
  ctx,
  entry,
}: {
  ctx: ItemContext;
  entry: ConfigurationItem;
}) {
  const query = useItems(ctx);
  const item = query.data?.items.find(
    (row) =>
      row.kind === entry.kind &&
      row.key === (entry.storedKey ?? entry.key) &&
      row.os === (entry.os ?? "any"),
  );
  if (query.isError) return <ItemFailure retry={() => void query.refetch()} />;
  if (!item || !query.isEnabled) return null;
  return <Share key={JSON.stringify(item)} ctx={ctx} item={item} />;
}
function Share({ ctx, item }: { ctx: ItemContext; item: Item }) {
  const write = useItemWrite(ctx, item);
  if (!write.enabled) return null;
  if (item.state === "exception") {
    return (
      <div className="grid gap-2">
        <Badge variant="info">Uses a different value here</Badge>
        {write.error ? <ItemFailure retry={write.retry} /> : null}
        {write.review ? (
          <>
            <ReachPreview ctx={ctx} review={write.review} />
            <Button
              size="sm"
              variant="outline"
              disabled={write.busy}
              onClick={write.cancel}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={write.locked}
              onClick={() => void write.save(write.review, undefined)}
            >
              Use shared value
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={write.locked}
            onClick={() =>
              write.reviewChange({
                action: "follow",
                scope: { kind: "here", environmentId: ctx.home.id },
              })
            }
          >
            Who gets it
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      {write.error ? <ItemFailure retry={write.retry} /> : null}
      <ItemSharing
        key={write.revision}
        ctx={ctx}
        item={item}
        busy={write.busy || Boolean(write.retry)}
        review={write.review}
        onReview={write.reviewScope}
        onSave={(review) => void write.save(review, undefined)}
        onCancel={write.cancel}
      />
    </div>
  );
}
