import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { environmentLabel } from "@/components/environments/environment-view";
import type { TaskHome } from "@/components/environments/task-environment-context";
import { useSandboxOffer } from "@/hooks/sandboxes/use-sandbox-offer";
import type { StageShape } from "@/lib/sandboxes/sandbox-stage-model";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  sandboxOsLabel,
  sandboxSizeLabel,
} from "@/lib/sandboxes/sandbox-strings";

export interface Review {
  readonly home: TaskHome;
  readonly taskId: string | null;
  readonly userId: string;
  readonly shape: StageShape;
  readonly finish: (answer: SendPreview | null) => void;
}

function readers(home: TaskHome, preview: SendPreview) {
  if (preview.audience === "personal") return "Only you can read it.";
  if (preview.audience === "everyone")
    return `Everyone in ${home.owner} can read this task.`;
  return `Only the ${preview.readerCount} members of ${home.name} can read this task.`;
}

export function ReviewSandbox({ review }: { review: Review }) {
  const { home, shape, finish } = review;
  const { answer, query } = useSandboxOffer(home, shape);
  const preview: SendPreview | null =
    !answer || "kind" in answer ? null : answer;
  const quote = preview?.quote;
  const confirm = () => {
    if (preview && quote && preview.expiresAtMs > Date.now()) finish(preview);
    else void query.refetch();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Start a sandbox</DialogTitle>
          <DialogDescription>{environmentLabel(home)}</DialogDescription>
        </DialogHeader>
        {preview && quote ? (
          <div className="flex flex-col gap-1 text-ui-sm">
            {review.taskId !== null ? (
              <span>{readers(home, preview)}</span>
            ) : null}
            <span>
              {sandboxOsLabel(shape.os)} ·{" "}
              {sandboxSizeLabel(shape.cpus, shape.memoryMb, null)} ·{" "}
              {preview.location}
            </span>
            <span>
              {preview.payerName} credits · {quote.pricePerHour} credits per
              hour
            </span>
            {preview.remaining !== null ? (
              <span>
                {Number(preview.remaining) / 1_000_000} credits left this month
              </span>
            ) : null}
          </div>
        ) : (
          <ReviewStatus
            home={home}
            loading={query.isFetching}
            contacts={answer && "kind" in answer ? answer.contacts : null}
          />
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => finish(null)}>
            Cancel
          </Button>
          <Button type="button" disabled={!quote} onClick={confirm}>
            Start a sandbox
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReviewStatus({
  home,
  loading,
  contacts,
}: {
  home: TaskHome;
  loading: boolean;
  contacts: readonly string[] | null;
}) {
  if (loading)
    return <p role="status">Checking who can read this task and who pays…</p>;
  if (!contacts) return <p role="alert">{CLOUD_UNAVAILABLE_MESSAGE}</p>;
  return (
    <p role="alert">
      {home.name} has reached its spending limit for this month.
      {contacts.length > 0 ? ` ${contacts.join(", ")} can raise it.` : null}
    </p>
  );
}
