/**
 * `IRunnerHost.openExternalLink` rejects with this when the browser would
 * block the new tab: it opens one only shortly after a click, and this link
 * came later. Nothing was opened, and the same call from inside a click works.
 */
export class LinkNeedsClickError extends Error {
  constructor() {
    super("The browser opens a link only from a click.");
    this.name = "LinkNeedsClickError";
  }
}
