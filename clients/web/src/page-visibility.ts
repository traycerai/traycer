import type { SystemResumeEvent } from "@traycer-clients/shared/platform/runner-host";
import {
  addHandler,
  type Disposable,
} from "@traycer-clients/shared/platform/uri-callback";

/**
 * The tab going out of sight and coming back, as the app's suspend and resume.
 * A hidden page proves only that it is not seen, not that anything stopped, so
 * a resume never says how long it took. One hidden and the visible after it
 * give one resume; a page that starts visible gives none.
 */
export class PageVisibility {
  private readonly resumeHandlers = new Set<
    (event: SystemResumeEvent) => void
  >();
  private readonly hiddenHandlers = new Set<() => void>();
  private hidden = document.visibilityState === "hidden";

  constructor() {
    document.addEventListener("visibilitychange", () => {
      const hidden = document.visibilityState === "hidden";
      if (hidden === this.hidden) return;
      this.hidden = hidden;
      if (hidden) {
        this.tell(this.hiddenHandlers, undefined);
      } else {
        this.tell(this.resumeHandlers, {
          backgroundedForMs: null,
          screenLocked: false,
        });
      }
    });
  }

  subscribe(handler: (event: SystemResumeEvent) => void): Disposable {
    return addHandler(this.resumeHandlers, handler);
  }

  subscribeHidden(handler: () => void): Disposable {
    return addHandler(this.hiddenHandlers, handler);
  }

  private tell<Event>(
    handlers: ReadonlySet<(event: Event) => void>,
    event: Event,
  ): void {
    for (const handler of [...handlers]) {
      try {
        handler(event);
      } catch (error) {
        // One bad subscriber must not cost the others their wake.
        console.error("[web] page visibility handler threw", error);
      }
    }
  }
}
