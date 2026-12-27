import type { ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { openingOnThisDevice } from "@/hooks/whats-new/use-whats-new-claim";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  hideWhatsNewOnStartPage,
  useWhatsNewProgressStore,
  whatsNewProgressFor,
  type WhatsNewProgress,
} from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";

/** The way back to a tour somebody left, and the bot they made in it. */
export function WhatsNewNotice(props: { readonly shown: boolean }): ReactNode {
  const userId = useAuthStore(accountUserId);
  const saved = useWhatsNewProgressStore((state) => state.progress);
  const progress = whatsNewProgressFor(saved, userId);
  if (!props.shown || !progress.onStartPage) return null;
  return (
    <div
      role="status"
      data-testid="whats-new-notice"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border/60 bg-foreground/3 px-3 py-1.5 text-ui-sm text-muted-foreground"
    >
      <span className="min-w-0 flex-1 basis-56">{lineOf(progress)}</span>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => useWhatsNewStore.getState().openAgain(userId)}
      >
        {progress.stop === null ? "Take the tour" : "Back to the tour"}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          hideWhatsNewOnStartPage(userId);
          toast("You can open the tour again in Settings › Getting started.");
        }}
      >
        Hide
      </Button>
    </div>
  );
}

function lineOf(progress: WhatsNewProgress): string {
  if (progress.botWaits) {
    return "Your bot is ready. Your next task starts with it.";
  }
  return (progress.opening ?? openingOnThisDevice()) === "from-v1"
    ? "See what's new in 2.0."
    : "See what Traycer can do.";
}
