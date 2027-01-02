import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { ShareScope } from "@traycer/protocol/environment/environment-settings";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { SharedVariableEdit } from "./use-scoped-variable-save";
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
  canShare,
  canWriteItems,
  itemVisit,
  prepareItem,
  readItems,
  useItemContext,
  useItemWrite,
  type ItemContext,
  type Reviewed,
} from "./scoped-items";
import { itemScope, type Item } from "./scoped-item-intent";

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
    !(
      (request.action === "replace" || request.action === "onlyHere") &&
      (request.kind === "variable" || request.kind === "env_override")
    )
  )
    return null;
  if (
    request.action === "onlyHere" &&
    !result.preview.before.some(
      (row) =>
        row.target.environmentId === request.operation.target.environmentId &&
        row.state === "following",
    )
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
  const rejoin = request.action === "onlyHere";
  if (!item?.source || item.state !== (rejoin ? "exception" : "following"))
    return null;
  // Only a fresh preview can prove that a reversible receipt still exists.
  const review = await prepareItem(cloud, ctx, item, {
    action: rejoin ? "follow" : change.action,
    scope,
    inverseOf: request.operation.operationId,
  });
  return { ctx, item, review };
}

function useCurrentVisit(ctx: ItemContext) {
  const current = useItemContext();
  return Boolean(
    current &&
    current !== "blocked" &&
    itemVisit(current) === itemVisit(ctx) &&
    current.identity.directory === ctx.identity.directory &&
    current.identity.scopedMethods === ctx.identity.scopedMethods,
  );
}

type VariableEdit = SharedVariableEdit & { finish: (saved: boolean) => void };

type ReviewProps = VariableEdit | (Restoration & { finish: () => void });

function useReview(props: ReviewProps) {
  const { ctx, item, finish } = props;
  const value = "value" in props ? props.value : undefined;
  const valid = useCurrentVisit(ctx);
  const write = useItemWrite(ctx, item);
  const review = "review" in props ? props.review : write.review;
  const choosing = !review && !write.retry;
  const locked = !valid || write.locked;
  const apply = async () => {
    if (valid && (await write.save(review, value))) finish(true);
  };
  return { write, valid, review, choosing, locked, apply };
}

export function ItemReview(props: ReviewProps) {
  const { ctx, item, finish } = props;
  const { write, valid, review, choosing, locked, apply } = useReview(props);
  const [choice, choose] = useState("");
  const scope = itemScope(item, ctx.home.id);
  const sharedAllowed = canShare(ctx, scope);
  const preview = () => {
    if (!valid) return;
    if (choice === "shared") write.reviewChange({ action: "replace", scope });
    if (choice === "here")
      write.reviewChange({
        action: "onlyHere",
        scope: { kind: "here", environmentId: ctx.home.id },
      });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !write.busy) finish(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Review</DialogTitle>
          <DialogDescription>
            {valid ? item.key : SETTINGS_REFUSED_MESSAGE}
          </DialogDescription>
        </DialogHeader>
        {valid && choosing ? (
          <RadioGroup
            aria-label="Where should the new value apply?"
            value={choice}
            onValueChange={choose}
            disabled={write.busy}
          >
            <strong>Where should the new value apply?</strong>
            <Label variant="option">
              <RadioGroupItem value="shared" disabled={!sharedAllowed} />
              Change everywhere it is shared
            </Label>
            <Label variant="option">
              <RadioGroupItem value="here" />
              Only in {ctx.home.name}
            </Label>
          </RadioGroup>
        ) : null}
        {valid && review ? <ReachPreview ctx={ctx} review={review} /> : null}
        {valid && write.error ? (
          <ItemFailure retry={write.retry ? () => void apply() : null} />
        ) : null}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => finish(false)}
            disabled={write.busy}
          >
            Cancel
          </Button>
          {choosing ? (
            <Button disabled={locked || !choice} onClick={preview}>
              Review
            </Button>
          ) : (
            <Button
              disabled={locked || write.error}
              onClick={() => void apply()}
            >
              Apply
            </Button>
          )}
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
        <ItemReview {...review} finish={() => setReview(null)} />
      ) : null}
    </ItemUndoContext.Provider>
  );
}
