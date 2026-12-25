import { registerPlugin } from "@capacitor/core";
import type { CanvasPage, ScreenArea } from "@traycer-clients/gui-app";

interface CanvasPagePlugin {
  setTouchAreas(options: {
    readonly areas: readonly ScreenArea[];
    readonly exclusions: readonly ScreenArea[];
  }): Promise<void>;
  setSharpness(options: { readonly sharpness: number }): Promise<void>;
}

const plugin = registerPlugin<CanvasPagePlugin>("CanvasPage");

/** The address `CanvasPage.swift` recognises as the canvas page's. */
const CANVAS_PAGE_ADDRESS = "about:blank#traycer-canvas-page";

/**
 * How long a sharpness has to hold before the page is laid out for it. A
 * pinch on the screen asks for one as it ends, but a wheel or a trackpad asks
 * with every step, and after each change the canvas is shown as a still
 * picture until WebKit has drawn the page again (`CanvasPage.swift`), which
 * would hold it still while it moves.
 */
const SHARPNESS_SETTLE_MS = 150;

type FramePoster = (frame: Window, message: unknown) => void;

function isFramePoster(value: unknown): value is FramePoster {
  return typeof value === "function";
}

/**
 * Opens the canvas page (`gui-app/src/lib/canvas-page.ts`): a window of this
 * app's own, which the native shell draws under the app's web view
 * (`ios/App/App/CanvasPage.swift`). It starts as an empty document; this
 * gives it the app's stylesheets and theme, keeps them in step, and lays it
 * out as wide as the app.
 */
export function openCanvasPage(): CanvasPage | null {
  // Each way this gives up is logged: the canvas is then drawn in the app's
  // page, as before the canvas page, and nothing else on screen says so.
  const view = window.open(CANVAS_PAGE_ADDRESS);
  if (view === null) {
    console.warn(
      "[canvas-page] not opened: window.open gave no window; the canvas is drawn in the app's page",
    );
    return null;
  }
  const page = view.document;
  const colorScheme = document.head.querySelector('meta[name="color-scheme"]');
  if (colorScheme !== null) page.head.append(colorScheme.cloneNode());
  page.body.style.overflow = "hidden";
  // Defined by the page itself: a frame is told the sender is the page whose
  // script made the call, and boards answer only to the page they are in.
  const poster = page.createElement("script");
  poster.textContent =
    'window.postToFrame = (frame, message) => frame.postMessage(message, "*")';
  page.head.append(poster);
  const postToFrame: unknown = Reflect.get(view, "postToFrame");
  if (!isFramePoster(postToFrame)) {
    console.warn(
      "[canvas-page] not opened: the page's script did not run; the canvas is drawn in the app's page",
    );
    view.close();
    return null;
  }
  // Painted less sharply, the page's view is made smaller and enlarged back
  // to the screen. The page is laid out as wide as the app's whatever its
  // view's size, so WebKit fits it to the view by scaling it, which is what
  // lowers the pixels it paints with, and nothing in it lays out again.
  const viewport = page.createElement("meta");
  viewport.name = "viewport";
  page.head.append(viewport);
  // The page is told how wide it is; the native side shows it in a smaller
  // view, and WebKit scales it down to fit, as low as a sharpness goes.
  const layOut = (): void => {
    viewport.content = `width=${window.innerWidth}, minimum-scale=0.1, maximum-scale=1, user-scalable=no, viewport-fit=cover`;
  };
  // The sharpness the page is laid out for, and the one last asked for.
  let sharpness = 1;
  let asked = 1;
  let settling: number | null = null;
  layOut();
  window.addEventListener("resize", layOut);
  // An iPhone unfolded with the keyboard up says it was resized before it has
  // its new width, so the measured size is followed too.
  const appSize = new ResizeObserver(layOut);
  appSize.observe(document.documentElement);
  // A page goes on naming the frame it last focused after another page takes
  // the focus. Here that is a board, and a later press into the same board
  // would move no focus in this page, so nothing would announce the press
  // (the guest-frame press relay in gui-app) and a menu open in the app's
  // page would stay open. Focusing this page's window when the app's page
  // takes the focus lets go of the board, as one page would; the app's page
  // keeps the focus.
  const letGoOfBoards = (): void => view.focus();
  window.addEventListener("focus", letGoOfBoards);
  const stopMirroring = mirrorAppStyles(page);
  return {
    document: page,
    postToFrame,
    setTouchAreas: (areas, exclusions) =>
      void plugin.setTouchAreas({ areas, exclusions }),
    setSharpness: (next) => {
      if (next === asked) return;
      asked = next;
      if (settling !== null) window.clearTimeout(settling);
      settling = null;
      if (next === sharpness) return;
      settling = window.setTimeout(() => {
        settling = null;
        sharpness = next;
        void plugin.setSharpness({ sharpness });
      }, SHARPNESS_SETTLE_MS);
    },
    close: () => {
      if (settling !== null) window.clearTimeout(settling);
      window.removeEventListener("resize", layOut);
      appSize.disconnect();
      window.removeEventListener("focus", letGoOfBoards);
      stopMirroring();
      view.close();
    },
  };
}

/**
 * The canvas page has none of the app's styles of its own. It gets a copy of
 * each stylesheet in the app's head, kept as the app adds and removes them,
 * and the attributes of the app's root element, where the theme and the
 * layout's measured insets are written.
 */
function mirrorAppStyles(page: Document): () => void {
  const copies = new Map<Element, Element>();
  const isStyle = (node: Element): node is HTMLStyleElement | HTMLLinkElement =>
    node instanceof HTMLStyleElement ||
    (node instanceof HTMLLinkElement && node.rel === "stylesheet");
  const copyStyles = (): void => {
    for (const [source, copy] of copies)
      if (!source.isConnected) {
        copy.remove();
        copies.delete(source);
      }
    // Each copy goes where its source is among the app's styles, so the
    // cascade is the same in both pages.
    let previous: Element | null = null;
    for (const source of document.head.children) {
      if (!isStyle(source)) continue;
      let copy = copies.get(source);
      if (copy === undefined) {
        copy = page.importNode(source, true);
        // A copied link keeps its relative address, which the empty page
        // would resolve against nothing.
        if (source instanceof HTMLLinkElement)
          copy.setAttribute("href", source.href);
        if (previous === null) page.head.prepend(copy);
        else previous.after(copy);
        copies.set(source, copy);
      } else if (copy.textContent !== source.textContent) {
        copy.textContent = source.textContent;
      }
      previous = copy;
    }
  };
  const copyRoot = (): void => {
    const root = page.documentElement;
    for (const name of root.getAttributeNames())
      if (!document.documentElement.hasAttribute(name))
        root.removeAttribute(name);
    for (const name of document.documentElement.getAttributeNames())
      root.setAttribute(
        name,
        document.documentElement.getAttribute(name) ?? "",
      );
  };
  copyStyles();
  copyRoot();
  const styles = new MutationObserver(copyStyles);
  styles.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  const root = new MutationObserver(copyRoot);
  root.observe(document.documentElement, { attributes: true });
  return () => {
    styles.disconnect();
    root.disconnect();
  };
}
