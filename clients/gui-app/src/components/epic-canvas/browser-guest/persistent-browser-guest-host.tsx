import {
  clearAllBrowserPeekFrames,
  subscribeFrameGeneration,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import { useLayoutEffect } from "react";
import {
  claimHostedPaneActivation,
  claimHostedPaneActivationFocus,
} from "@/components/epic-canvas/pane-activation";
import {
  claimHostedTopLevelActivationFocus,
  claimHostedTopLevelActivationPointerDown,
} from "@/components/epic-canvas/surface-host/hosted-top-level-activation";
import { startAgentFocusGuard } from "@/lib/browser-view/guest/agent-focus-guard";
import { startPagePrompts } from "@/lib/browser-view/guest/page-prompts";
import { startPasskeyPickers } from "@/lib/browser-view/guest/passkey-pickers";
import {
  startPersistentBrowserGuestHost,
  parkTaskGuests,
  type BrowserGuestActivateEvent,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { useRunnerHost } from "@/providers/use-runner-host";

function activateGuestPointer(
  viewTabId: string,
  paneId: string,
  event: BrowserGuestActivateEvent,
): void {
  claimHostedPaneActivation(viewTabId, paneId, event);
  claimHostedTopLevelActivationPointerDown(
    event.scope,
    event.target,
    event.defaultPrevented,
  );
}

function activateGuestFocus(
  viewTabId: string,
  paneId: string,
  event: BrowserGuestActivateEvent,
): void {
  claimHostedPaneActivationFocus(viewTabId, paneId, event);
  claimHostedTopLevelActivationFocus(
    event.scope,
    event.target,
    event.defaultPrevented,
  );
}

/**
 * Window-level guest host. First child of RunnerHostProvider so its
 * layout effect runs before later siblings (session coordinators) start,
 * and the agent focus guard's window listeners run ahead of every other.
 */
export function PersistentBrowserGuestHost(): null {
  const runnerHost = useRunnerHost();
  const { browserView } = runnerHost;
  useLayoutEffect(() => {
    const stop = subscribeFrameGeneration(parkTaskGuests);
    const suspended = runnerHost.onSystemSuspended((cause) => {
      if (cause !== "interrupted") clearAllBrowserPeekFrames();
    });
    const resumed = runnerHost.onSystemResumed(({ screenLocked }) => {
      if (screenLocked) clearAllBrowserPeekFrames();
    });
    return () => {
      stop();
      suspended.dispose();
      resumed.dispose();
    };
  }, [runnerHost]);
  useLayoutEffect(() => {
    if (browserView === null) return undefined;
    const stopFocusGuard = startAgentFocusGuard(browserView);
    const stopHost = startPersistentBrowserGuestHost(browserView, {
      pointerDown: activateGuestPointer,
      focus: activateGuestFocus,
    });
    const stopPrompts = startPagePrompts(browserView);
    const stopPasskeys = startPasskeyPickers(browserView);
    return () => {
      stopPasskeys();
      stopPrompts();
      stopHost();
      stopFocusGuard();
    };
  }, [browserView]);
  return null;
}
