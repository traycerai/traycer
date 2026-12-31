import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type {
  CanvasBox,
  CanvasElement,
  CanvasPageActivity,
} from "@/lib/sandbox/canvas-bridge";
import type { CanvasSelection } from "./canvas-selection-store";

export function selectionMatches(
  selection: CanvasSelection | null,
  identity: {
    readonly artifactId: string;
    readonly boardPath: string;
    readonly marker: number | null;
    readonly tid: string | null;
  },
): selection is CanvasSelection {
  return (
    selection !== null &&
    selection.artifactId === identity.artifactId &&
    selection.boardPath === identity.boardPath &&
    selection.element.marker === identity.marker &&
    selection.element.tid === identity.tid
  );
}

export async function selectedCanvasBox(
  bridge: SandboxBridgeHost,
  element: CanvasElement,
): Promise<CanvasBox | null> {
  if (element.tid !== null) return bridge.elementBox({ tid: element.tid });
  if (element.marker !== null)
    return bridge.elementBox({ marker: element.marker });
  const found = await bridge.hitTest({
    x: element.box.x + element.box.width / 2,
    y: element.box.y + element.box.height / 2,
  });
  return found?.selector === element.selector ? found.box : null;
}

export function sameCanvasBox(a: CanvasBox, b: CanvasBox): boolean {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}

/**
 * Runs `measure` now, and again whenever the page can have laid out anew,
 * until the answer is called. What a page moves without a word is polled for.
 */
export function measureOnLayout(
  bridge: SandboxBridgeHost,
  /** What the page says that calls for another measurement. */
  heard: readonly CanvasPageActivity["kind"][],
  measure: (isWanted: () => boolean) => Promise<void>,
): () => void {
  let active = true;
  let pending = false;
  // A move while a measurement is out is measured once that one lands, so
  // what is measured comes to rest where the page did.
  let movedSince = false;
  const refresh = async (): Promise<void> => {
    if (pending) {
      movedSince = true;
      return;
    }
    pending = true;
    try {
      await measure(() => active);
    } catch {
      /* A replaced or disposed frame will be registered again. */
    } finally {
      pending = false;
    }
    if (movedSince && active) {
      movedSince = false;
      await refresh();
    }
  };
  const layoutChanged = (): void => {
    void refresh();
  };
  layoutChanged();
  const timer = window.setInterval(layoutChanged, 250);
  window.addEventListener("resize", layoutChanged);
  window.addEventListener("scroll", layoutChanged, true);
  // A page scrolled or zoomed inside its own document, which no listener
  // here can hear.
  const stopPageLayout = bridge.onPageActivity((activity) => {
    if (heard.includes(activity.kind)) layoutChanged();
  });
  return () => {
    active = false;
    window.clearInterval(timer);
    window.removeEventListener("resize", layoutChanged);
    window.removeEventListener("scroll", layoutChanged, true);
    stopPageLayout();
  };
}
