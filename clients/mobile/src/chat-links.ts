import {
  parseChatLink,
  type ChatLink,
} from "@traycer-clients/shared/platform/chat-link";

const LAST_OPENED_KEY = "traycer.chat-link.last-opened";

/** The "Open in Traycer" links the OS hands this app. */
export class MobileChatLinks {
  constructor(
    private readonly scheme: string,
    private readonly open: (link: ChatLink) => void,
  ) {}

  /**
   * Whether `url` is such a link. Capacitor reports the last opened URL as the
   * launch again after the page reloads in a running app, so a launch this run
   * already opened is not opened twice; session storage ends with the run.
   */
  offer(url: string, arrival: "launch" | "open"): boolean {
    const link = parseChatLink(url, this.scheme);
    if (link === null) return false;
    if (
      arrival === "launch" &&
      window.sessionStorage.getItem(LAST_OPENED_KEY) === url
    ) {
      return true;
    }
    window.sessionStorage.setItem(LAST_OPENED_KEY, url);
    this.open(link);
    return true;
  }
}
