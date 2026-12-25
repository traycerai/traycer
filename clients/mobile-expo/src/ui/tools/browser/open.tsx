import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { DEFAULT_BROWSER_TILE_URL } from "@/lib/browser-view/browser-tile-defaults";
import { loopbackAddressOf } from "@/lib/browser-view/open-on-phone/loopback-page";
import { Linking } from "react-native";
import type { ComputerClient } from "../../../client";
import { toast } from "../../parts";
import type { Navigator } from "../../shell/navigator";
import { Browser } from "./Browser";

export interface BrowserTarget {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly hostId: string;
  readonly sessionId: string;
  /** Null opens the session's tab an agent is using, else its first. */
  readonly tabId: string | null;
}

/** Over the whole app: a sheet would take the page's drags for its own. */
export function openBrowser(
  navigator: Navigator,
  title: string,
  { computer, taskId, ...first }: BrowserTarget,
): void {
  navigator.pushRoot({
    title,
    render: () => <Browser computer={computer} taskId={taskId} first={first} />,
  });
}

/** A new tab on that computer, showing `url` or its local servers. */
export function openNewBrowser(
  navigator: Navigator,
  {
    computer,
    taskId,
    hostId,
  }: { computer: ComputerClient; taskId: string; hostId: string },
  url: string | null,
): void {
  navigator.pushRoot({
    title: "New tab",
    render: () => (
      <Browser
        computer={computer}
        taskId={taskId}
        first={{ hostId, url: url ?? DEFAULT_BROWSER_TILE_URL }}
      />
    ),
  });
}

/**
 * Opens a link that came from a computer. A localhost page is served there, so
 * it opens as a browser tab on that computer. Any other link opens on the phone.
 */
export function openHostLink(
  navigator: Navigator,
  {
    computer,
    hostId,
    taskId,
    url,
  }: { computer: ComputerClient; hostId: string; taskId: string; url: string },
): void {
  const page = parseHttpUrl(url);
  if (page !== null && loopbackAddressOf(page.hostname) !== null)
    return openNewBrowser(navigator, { computer, taskId, hostId }, page.href);
  void Linking.openURL(url).catch(() =>
    toast({ tone: "error", message: "Couldn’t open this link." }),
  );
}
