import {
  parseChatLink,
  type ChatLink,
} from "@traycer-clients/shared/platform/chat-link";

const OPENED_KEY_PREFIX = "traycer.chat-link.opened:";

/** The "Open in Traycer" links the OS hands this app. */
export class MobileChatLinks {
  constructor(
    private readonly scheme: string,
    private readonly open: (link: ChatLink) => void,
  ) {}

  /**
   * Whether `url` is such a link. After the page reloads in a running app,
   * Capacitor reports a URL this run already opened as the launch again (the
   * first one on Android, the last one on iOS), so a launch this run opened is
   * not opened twice; session storage ends with the run.
   */
  offer(url: string, arrival: "launch" | "open"): boolean {
    const link = parseChatLink(url, this.scheme);
    if (link === null) return false;
    const openedKey = `${OPENED_KEY_PREFIX}${url}`;
    if (
      arrival === "launch" &&
      window.sessionStorage.getItem(openedKey) !== null
    ) {
      return true;
    }
    window.sessionStorage.setItem(openedKey, "true");
    this.open(link);
    return true;
  }
}
