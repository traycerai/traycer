import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useHostPreviousAccountRemove } from "@/hooks/host/use-host-previous-account";
import { providerDisplayName } from "@/lib/provider-ordering";
import { cn } from "@/lib/utils";
import {
  PREVIOUS_ACCOUNT_STILL_HERE,
  previousAccountWords,
  type PreviousAccountHeld,
} from "@traycer-clients/shared/host-client/previous-account-words";

const REMOVE_TITLE = "Remove the previous account's settings?";
const REMOVE_FAILED = "Couldn't remove the previous account's settings.";

type PreviousAccountPresentation =
  | { readonly kind: "overview"; readonly hostName: string }
  | {
      readonly kind: "window";
      readonly align: "center" | "end";
      readonly onSignOut: (() => void) | undefined;
    };

export function PreviousAccountRemoval(props: {
  readonly hostId: string;
  readonly held: PreviousAccountHeld;
  readonly presentation: PreviousAccountPresentation;
}): ReactNode {
  const { held, presentation } = props;
  const [snapshot, setSnapshot] = useState<PreviousAccountHeld | null>(null);
  const remove = useHostPreviousAccountRemove(props.hostId);
  const cancel = () => setSnapshot(null);
  const confirm = () => {
    if (snapshot === null || remove.isPending) return;
    remove.mutate(
      { planRef: snapshot.planRef },
      {
        // A lost answer stays silent, and the next read decides the prompt: a
        // removal that succeeded clears it. A failed one leaves it, so Remove
        // can be pressed again.
        onSuccess: (result) => {
          if (result.outcome === "failed") toast.error(REMOVE_FAILED);
        },
        onSettled: cancel,
      },
    );
  };
  const asking = snapshot !== null;
  const inlineConfirm = asking && presentation.kind === "window";
  const stale =
    remove.data?.outcome === "stale" &&
    remove.variables?.planRef === held.planRef;
  const primary = (
    <Button
      type="button"
      size="sm"
      variant={REMOVE_VARIANTS[inlineConfirm ? "confirm" : presentation.kind]}
      disabled={remove.isPending || stale}
      onClick={inlineConfirm ? confirm : () => setSnapshot(held)}
    >
      {inlineConfirm ? "Remove" : "Remove…"}
    </Button>
  );
  const removesKeeps = asking ? <RemovesAndKeeps held={snapshot} /> : null;
  const words = previousAccountWords(held, providerDisplayName);
  if (presentation.kind === "overview") {
    return (
      <>
        <div className="flex items-center gap-2 rounded-md border border-border/60 bg-foreground/3 px-3 py-2.5 text-ui-sm text-muted-foreground">
          <span className="min-w-0 flex-1">
            {`Previous account's settings are still on ${presentation.hostName}: ${words.total}.`}
          </span>
          {primary}
        </div>
        <ConfirmDestructiveDialog
          open={asking}
          onOpenChange={cancel}
          title={REMOVE_TITLE}
          description={null}
          cascadeSummary={null}
          actionLabel="Remove"
          isPending={remove.isPending}
          blockedReason={null}
          onConfirm={confirm}
        >
          <div className="px-5 pb-5">{removesKeeps}</div>
        </ConfirmDestructiveDialog>
      </>
    );
  }
  const secondary = asking ? cancel : presentation.onSignOut;
  return (
    <>
      {windowTitle(presentation.align, asking)}
      {removesKeeps ?? (
        <p className="text-ui-sm text-muted-foreground">{words.summary}</p>
      )}
      <div
        className={cn(
          "flex flex-wrap items-center gap-2",
          WINDOW_ALIGNMENT[presentation.align],
        )}
      >
        {secondary ? (
          <Button
            type="button"
            size="sm"
            variant={asking ? "ghost" : "outline"}
            disabled={remove.isPending}
            onClick={secondary}
          >
            {asking ? "Cancel" : "Sign out"}
          </Button>
        ) : null}
        {primary}
      </div>
    </>
  );
}

const REMOVE_VARIANTS = {
  confirm: "destructive",
  overview: "outline",
  window: "default",
} as const;
const WINDOW_ALIGNMENT = { center: "justify-center", end: "justify-end" };

function windowTitle(align: "center" | "end", asking: boolean): ReactNode {
  const Title = align === "center" ? "h2" : DialogTitle;
  return (
    <Title className="font-heading text-lg leading-none font-medium">
      {asking ? REMOVE_TITLE : PREVIOUS_ACCOUNT_STILL_HERE}
    </Title>
  );
}

function RemovesAndKeeps({
  held,
}: {
  readonly held: PreviousAccountHeld;
}): ReactNode {
  const words = previousAccountWords(held, providerDisplayName);
  return (
    // align-ok: both lists read down one left edge.
    <div className="flex w-full flex-col gap-3 text-left text-ui-sm">
      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground">Removes</h3>
        <ul className="flex list-disc flex-col gap-0.5 pl-4 text-muted-foreground">
          <li>{words.settings}</li>
          <li>{words.signIns}</li>
          <li>Changes made only on this computer by the previous account</li>
        </ul>
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground">Keeps</h3>
        <ul className="list-disc pl-4 text-muted-foreground">
          <li>Your projects and their files</li>
        </ul>
      </section>
    </div>
  );
}
