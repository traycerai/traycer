import { use, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type {
  BrowserReopenTabHereRefusalReason,
  BrowserTabNativePlacement,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserReopenTabHere } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { BrowserNativeHandoffContext } from "./browser-tile-placement-context";
import { isMobileApp } from "@/lib/mobile-app";
import { browserMutationKeys } from "@/lib/query-keys";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { openNativelyElsewhereSentence } from "./browser-native-elsewhere";

export interface BrowserNativeElsewhereSurfaceProps {
  readonly sessionId: string;
  readonly tabId: string;
  readonly nativePlacement: BrowserTabNativePlacement | null;
  /** This desktop window, when the tab can open here as a real tab; else `null`. */
  readonly targetWindowId: string | null;
  readonly reopenTabHere: BrowserReopenTabHere;
}

function refusalMessage(reason: BrowserReopenTabHereRefusalReason): string {
  switch (reason) {
    case "not_owner":
      return "Only the person who owns this browser can continue it here.";
    case "tab_not_found":
      return "This tab is no longer open.";
    case "agent_busy_timeout":
      return "An agent is still using this tab. Try again in a moment.";
    case "no_runtime":
      return "This tab can't open here right now. Try again in a moment.";
  }
}

/**
 * The one action that reopens a tab where this device can reach it: "Continue
 * on phone" in the phone app, "Continue here" elsewhere. It asks first,
 * because the page reloads and does not go back by itself.
 *
 * The selected pane retires its media subscriber on a confirmed native move.
 * Other tiles re-render from the session's new runtime. `onFailure` is told `null` when a
 * request starts and the reader's message when one fails: a refusal names
 * its reason, and anything else is the stream going away, which only a
 * reconnect answers. These are the surface's own words, not a host error's.
 */
export function BrowserContinueHereButton(props: {
  readonly sessionId: string;
  readonly tabId: string;
  /** This desktop window, when the tab can open here as a real tab; else `null`. */
  readonly targetWindowId: string | null;
  readonly reopenTabHere: BrowserReopenTabHere;
  readonly size: "sm" | "xs";
  readonly onFailure: (message: string | null) => void;
}) {
  const { sessionId, tabId, targetWindowId, reopenTabHere, onFailure } = props;
  const onHandoff = use(BrowserNativeHandoffContext);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const actionLabel = isMobileApp() ? "Continue on phone" : "Continue here";
  const reopen = useMutation({
    mutationKey: browserMutationKeys.reopenTabHere(sessionId, tabId),
    retry: false,
    mutationFn: () => reopenTabHere(sessionId, tabId, targetWindowId),
    onSuccess: (outcome) => {
      if (outcome.ok) onHandoff?.(outcome);
      else onFailure(refusalMessage(outcome.reason));
    },
    onError: () => {
      onFailure("Connection lost. Try again once reconnected.");
    },
  });

  const confirm = (): void => {
    setConfirmOpen(false);
    onFailure(null);
    reopen.mutate();
  };

  return (
    <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={props.size}
          disabled={reopen.isPending}
        >
          {reopen.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId="browser-continue-here-spinner"
              variant={undefined}
            />
          ) : null}
          {actionLabel}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`${actionLabel}?`}</DialogTitle>
          <DialogDescription>
            The page reloads here and stays here. Anything not saved on it is
            lost.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" size="sm" onClick={confirm}>
            Reload and continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A tab drawn in a desktop app on another device that is not offered here
 * (see {@link offersContinueHere}): where it is, and nothing to press.
 */
export function BrowserNativeElsewhereNote(props: {
  readonly nativePlacement: BrowserTabNativePlacement | null;
}) {
  const deviceLabel = props.nativePlacement?.deviceLabel?.trim() ?? "";
  return (
    <div
      data-testid="browser-native-elsewhere-note"
      className="flex h-full w-full items-center justify-center px-6 text-center"
    >
      <p role="status" className="max-w-md text-ui-sm text-muted-foreground">
        {openNativelyElsewhereSentence(
          deviceLabel.length > 0 ? deviceLabel : "another device",
        )}
      </p>
    </div>
  );
}

/**
 * A tab drawn in a desktop app on another device, and the one action that
 * reopens it where this device can reach it. Looking moves nothing.
 */
export function BrowserNativeElsewhereSurface(
  props: BrowserNativeElsewhereSurfaceProps,
) {
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const deviceLabel = props.nativePlacement?.deviceLabel?.trim() ?? "";
  const heading =
    deviceLabel.length > 0
      ? `Open on ${deviceLabel}`
      : "Open in the desktop app on another device";

  return (
    <div
      data-testid="browser-native-elsewhere"
      className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center"
    >
      <p role="status" className="text-ui-sm font-medium text-foreground">
        {heading}
      </p>
      <p className="max-w-md text-ui-sm text-muted-foreground">
        Continuing reloads the page.
      </p>
      <BrowserContinueHereButton
        sessionId={props.sessionId}
        tabId={props.tabId}
        targetWindowId={props.targetWindowId}
        reopenTabHere={props.reopenTabHere}
        size="sm"
        onFailure={setErrorMessage}
      />
      {errorMessage !== null ? (
        <p role="alert" className="max-w-md text-ui-sm text-destructive">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
