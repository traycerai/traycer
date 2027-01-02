import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { ShareScope } from "@traycer/protocol/environment/environment-settings";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog";
import { ItemFailure, ReachPreview } from "./item-sharing";
import { ItemUndoContext } from "./item-undo-context";
import { useLiveFlag } from "./configuration-source";
import {
  canWriteItems,
  itemVisit,
  prepareItem,
  readItems,
  useItemContext,
  useItemWrite,
  type ItemContext,
  type Reviewed,
} from "./scoped-items";
import type { Item } from "./scoped-item-intent";

interface Restoration {
  ctx: ItemContext;
  item: Item;
  review: Reviewed;
}

function previousScope(change: Reviewed): ShareScope | null {
  const { request, result } = change;
  if (request.inverseOf || request.kind === "managed_profile") return null;
  if (
    request.action !== "share" &&
    !(request.action === "replace" && request.kind === "variable")
  )
    return null;
  const prior = result.preview.previousScope;
  if (!prior)
    return {
      kind: "here",
      environmentId: request.operation.target.environmentId,
    };
  if (
    prior.kind === "fixed" ||
    prior.kind === "includingFuture" ||
    prior.kind === "here"
  )
    return prior;
  return null;
}

async function prepareUndo(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  change: Reviewed,
): Promise<Restoration | null> {
  const scope = previousScope(change);
  if (!scope || !canWriteItems(ctx)) return null;
  const { request } = change;
  const { items } = await readItems(cloud, ctx);
  const item = items.find(
    (row) =>
      row.kind === request.kind &&
      row.key === request.key &&
      row.os === request.os,
  );
  if (!item || item.state !== "following" || !item.source) return null;
  // Only a fresh preview can prove that a reversible receipt still exists.
  const review = await prepareItem(cloud, ctx, item, {
    action: change.action,
    scope,
    inverseOf: request.operation.operationId,
  });
  return { ctx, item, review };
}

function UndoReview({
  restoration,
  close,
}: {
  restoration: Restoration;
  close: () => void;
}) {
  const { ctx, item, review } = restoration;
  const current = useItemContext();
  const valid = Boolean(
    current &&
    current !== "blocked" &&
    itemVisit(current) === itemVisit(ctx) &&
    current.identity.directory === ctx.identity.directory &&
    current.identity.scopedMethods === ctx.identity.scopedMethods,
  );
  const write = useItemWrite(ctx, item);
  const apply = async () => {
    if (valid && (await write.save(review, undefined))) close();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !write.busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Review</DialogTitle>
          <DialogDescription>
            {valid ? item.key : SETTINGS_REFUSED_MESSAGE}
          </DialogDescription>
        </DialogHeader>
        {valid ? <ReachPreview ctx={ctx} review={review} /> : null}
        {valid && write.error ? (
          <ItemFailure retry={write.retry ? () => void apply() : null} />
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={write.busy}>
            Cancel
          </Button>
          <Button
            disabled={!valid || write.locked || write.error}
            onClick={() => void apply()}
          >
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ItemUndoProvider({ children }: { children: ReactNode }) {
  const [review, setReview] = useState<Restoration | null>(null);
  const [id] = useState(() => crypto.randomUUID());
  const live = useLiveFlag(true);
  const generation = useRef(0);
  useEffect(() => () => void toast.dismiss(id), [id]);
  const offer = (
    cloud: EnvironmentCloud,
    ctx: ItemContext,
    change: Reviewed,
  ) => {
    const ticket = ++generation.current;
    toast.dismiss(id);
    void prepareUndo(cloud, ctx, change).then(
      (restoration) => {
        if (
          !restoration ||
          !live() ||
          generation.current !== ticket ||
          !cloud.onOriginSignIn()
        )
          return;
        toast("Saved", {
          id,
          duration: 8000,
          action: {
            label: "Undo",
            onClick: (event) => {
              event.currentTarget.blur();
              if (
                !live() ||
                generation.current !== ticket ||
                !cloud.onOriginSignIn()
              ) {
                toast.error(SETTINGS_REFUSED_MESSAGE);
                return;
              }
              setReview(restoration);
            },
          },
        });
      },
      () => undefined,
    );
  };
  return (
    <ItemUndoContext.Provider value={offer}>
      {children}
      {review ? (
        <UndoReview restoration={review} close={() => setReview(null)} />
      ) : null}
    </ItemUndoContext.Provider>
  );
}
