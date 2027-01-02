import { type ReactNode } from "react";
import type { ShareScope } from "@traycer/protocol/environment/environment-settings";
import { Button } from "@/components/ui/button";
import { SharingPicker } from "./sharing-picker";
import { useHostDirectory } from "@/lib/host";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { canShare, type ItemContext, type Reviewed } from "./scoped-items";
import { itemScope, type Item } from "./scoped-item-intent";

export function ItemFailure({ retry }: { retry: (() => void) | null }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 text-ui-sm text-destructive"
    >
      {SETTINGS_REFUSED_MESSAGE}
      {retry ? (
        <Button size="sm" variant="outline" onClick={retry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function ItemRead({
  failed,
  busy,
  children,
  retry,
}: {
  failed: boolean;
  busy: boolean;
  children: ReactNode;
  retry: () => void;
}) {
  if (failed) return <ItemFailure retry={retry} />;
  if (busy) return <MutedAgentSpinner />;
  return children;
}

export function ItemSharing(props: {
  ctx: ItemContext;
  item: Item;
  busy: boolean;
  review: Reviewed | null;
  onReview: (scope: ShareScope) => void;
  onSave: (review: Reviewed) => void;
  onCancel: () => void;
  onOpen?: () => void;
}) {
  const { ctx, item, review } = props;
  if (ctx.home.personal && ctx.home.isDefault && ctx.owner.total === 1)
    return null;
  const initial = itemScope(item, ctx.home.id);
  if (item.state !== "following" || !canShare(ctx, initial)) return null;
  const submit = (scope: ShareScope) => {
    if (review) props.onSave(review);
    else if (canShare(ctx, scope)) props.onReview(scope);
  };
  return (
    <SharingPicker
      ctx={ctx}
      initial={initial}
      currentIds={
        initial.kind === "fixed" ? initial.environmentIds : [ctx.home.id]
      }
      busy={props.busy}
      onCancel={props.onCancel}
      onOpen={props.onOpen}
      canChoose={(id) => canShare(ctx, { kind: "here", environmentId: id })}
      futureAllowed={canShare(ctx, { kind: "includingFuture" })}
      onSubmit={submit}
      button={review ? "Apply" : "Review"}
      detail={null}
      review={review ? <ReachPreview ctx={ctx} review={review} /> : null}
    />
  );
}

const list = new Intl.ListFormat("en-GB");

export function ReachPreview({
  ctx,
  review,
}: {
  ctx: ItemContext;
  review: Reviewed;
}) {
  const directory = useHostDirectory();
  const destinations = review.result.preview.after;
  const visible = destinations.filter((row) =>
    ctx.homes.some((home) => home.id === row.target.environmentId),
  );
  const computers = (ids: readonly string[]) =>
    ids.flatMap((id) => directory.findById(id)?.label ?? []);
  const names = review.request.inverseOf
    ? []
    : visible
        .filter((row) => row.state === "following")
        .flatMap((row) => computers(row.computers));
  return (
    <div className="grid gap-1 text-ui-xs">
      {review.request.kind === "secret" && names.length > 0 ? (
        <>
          <strong>Computers that will receive the shared value</strong>
          <span>{names.join(", ")}</span>
        </>
      ) : null}
      {visible.map((row) => {
        const home = ctx.homes.find(
          (candidate) => candidate.id === row.target.environmentId,
        );
        if (!home) return null;
        if (review.request.inverseOf) {
          const labels = computers(row.computers);
          return (
            <div
              key={home.id}
              className="flex flex-wrap justify-between gap-2 border-b border-border/60 py-2 text-ui-sm"
            >
              <div>
                <strong>{home.name}</strong>
                {labels.length > 0 ? (
                  <p className="text-muted-foreground">{list.format(labels)}</p>
                ) : null}
              </div>
              <span>{stateLabel(row.state)}</span>
            </div>
          );
        }
        if (review.request.kind === "secret" && row.state === "exception") {
          const labels = computers(row.computers);
          if (labels.length)
            return (
              <p key={home.id}>
                {list.format(labels)} {labels.length === 1 ? "keeps" : "keep"}{" "}
                {home.name}’s value.
              </p>
            );
        }
        return (
          <p key={home.id}>
            {home.name} · {stateLabel(row.state)}
          </p>
        );
      })}
    </div>
  );
}

function stateLabel(state: "following" | "exception" | "absent") {
  if (state === "following") return "Shared value";
  return state === "exception" ? "Uses a different value" : "Remove here";
}
