import {
  artifactPagePaths,
  type ArtifactManifest,
} from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { SandboxHtmlScroll } from "@/lib/sandbox/bridge-host";
import type {
  CanvasElement,
  CanvasTextSelection,
} from "@/lib/sandbox/canvas-bridge";
import type { SandboxTheme } from "@/lib/sandbox/theme-map";
import type { HtmlScene, ToViewer, ViewerPin } from "../protocol";
import { tell } from "./app";
import { pickForComment } from "./comments";
import { filesChanged, openFrame, type Frame } from "./frame";
import { linkedFolder } from "./links";
import { button, make } from "./view";

const SCALE_SETTLES_MS = 150;

/** A folder of pages in one frame. The app keeps the way back between them. */
export function showHtml(scene: HtmlScene, root: HTMLElement) {
  let { theme, scale, path: page } = scene;
  let manifest: ArtifactManifest = scene.source.manifest;
  let pins: readonly ViewerPin[] = scene.pins;
  let commenting = false;
  let ready = false;
  let scroll: { path: string; at: SandboxHtmlScroll } | null = null;
  let frame: Frame | null = null;
  let drawing = 0;
  let settling = 0;
  const overlay = make("div", "pins");
  const outline = make("div", "outline");
  const selected = button("Comment", "comment-selection");
  let selection: CanvasTextSelection | null = null;
  selected.hidden = true;
  outline.hidden = true;
  root.append(overlay);
  overlay.append(outline, selected);

  function tellPage(): void {
    if (frame === null || !ready) return;
    frame.bridge.setHtmlView({ enabled: true, scale, commenting });
    void frame.bridge.setMode(commenting ? "edit" : "play");
  }

  async function drawPins(): Promise<void> {
    const drawn = ++drawing;
    const bridge = frame?.bridge;
    const here = ready ? pins.filter((pin) => pin.page === page) : [];
    const boxes = await Promise.all(
      here.map((pin) => bridge?.elementBox({ tid: pin.elementId }) ?? null),
    );
    if (drawn !== drawing) return;
    overlay.querySelectorAll(".pin").forEach((pin) => pin.remove());
    here.forEach((pin, index) => {
      const box = boxes[index];
      if (box === null) return;
      const mark = button(pin.label, pin.resolved ? "pin resolved" : "pin");
      mark.setAttribute("aria-label", `Comment ${pin.label}`);
      mark.style.left = `${Math.min(box.x + box.width, root.clientWidth - 18)}px`;
      mark.style.top = `${Math.max(18, box.y)}px`;
      mark.addEventListener("click", () =>
        tell({ type: "pin", threadId: pin.threadId }),
      );
      overlay.append(mark);
    });
  }

  function clearDraft(): void {
    outline.hidden = true;
    selected.hidden = true;
    selection = null;
    void frame?.bridge.clearTextSelection();
  }

  function open(): void {
    frame?.dispose();
    ready = false;
    clearDraft();
    frame = openFrame({
      source: { ...scene.source, manifest },
      theme,
      entryPath: page,
      title: "Artifact page",
      displayMode: "inline",
      pages: {
        onNavigate(path) {
          page = path;
          if (scroll?.path !== path) scroll = null;
          clearDraft();
          tell({ type: "page", path });
        },
        onPageMissing: () => tell({ type: "missing" }),
        onPageUnreachable: () => tell({ type: "unreachable" }),
      },
      events: {
        onStatus(status) {
          ready = status === "ready";
          tell({ type: "status", board: null, status });
          if (!ready) return;
          tellPage();
          if (scroll?.path === page)
            frame?.bridge.restoreHtmlScroll(scroll.at, { onlyIfAtTop: false });
          void drawPins();
        },
        onHtmlZoom(next) {
          scale = next;
          // A pinch changes it at each touch move, and the app draws its bar.
          window.clearTimeout(settling);
          settling = window.setTimeout(
            () => tell({ type: "scale", scale }),
            SCALE_SETTLES_MS,
          );
        },
        onHtmlScroll(at) {
          scroll = { path: page, at };
          outline.hidden = true;
          void drawPins();
        },
        onArtifactLink: (link) =>
          tell({ type: "artifact-link", folder: linkedFolder(link) }),
        onTextSelection(next) {
          selection = next;
          const last = next?.rects.at(-1);
          selected.hidden = !commenting || last === undefined;
          if (last === undefined) return;
          selected.style.left = `${Math.max(8, Math.min(last.x, root.clientWidth - 120))}px`;
          selected.style.top = `${last.y + last.height + 8}px`;
        },
      },
    });
    if (frame === null) {
      tell({ type: "status", board: null, status: "crashed" });
      return;
    }
    const { bridge } = frame;
    bridge.onPageActivity((activity) => {
      if (activity.kind === "layout") void drawPins();
      if (activity.kind !== "pick" || !commenting) return;
      void bridge.hitTest(activity).then(async (element) => {
        if (element === null) return;
        const target = await pickForComment(bridge, picked(element, null));
        if (target === null || !commenting) return;
        const { x, y, width, height } = target.box;
        Object.assign(outline.style, {
          left: `${x}px`,
          top: `${y}px`,
          width: `${width}px`,
          height: `${height}px`,
        });
        outline.hidden = false;
      });
    });
    root.prepend(frame.element);
  }

  function picked(element: CanvasElement, text: CanvasTextSelection | null) {
    return {
      artifactId: scene.source.artifactId,
      manifest,
      page,
      element,
      text,
    };
  }

  selected.addEventListener("click", () => {
    const bridge = frame?.bridge;
    if (selection === null || bridge === undefined) return;
    void pickForComment(bridge, picked(selection.element, selection));
  });
  open();

  return {
    receive(message: ToViewer): void {
      switch (message.type) {
        case "page":
          if (frame === null || !frame.go(message.path))
            tell({ type: "missing" });
          else {
            ready = false;
            page = message.path;
            void drawPins();
          }
          return;
        case "scale":
          window.clearTimeout(settling);
          scale = message.scale;
          tellPage();
          return;
        case "commenting":
          commenting = message.on;
          if (!commenting) clearDraft();
          tellPage();
          return;
        case "draft-closed":
          clearDraft();
          return;
        case "pins":
          pins = message.pins;
          void drawPins();
          return;
        case "show-pin": {
          const pin = pins.find((item) => item.threadId === message.threadId);
          if (pin?.page === page)
            void frame?.bridge.revealElement({ tid: pin.elementId });
          return;
        }
        case "manifest": {
          const before = manifest;
          manifest = message.manifest;
          const others = artifactPagePaths(manifest);
          if (
            filesChanged(
              before,
              manifest,
              (path) => path === page || !others.includes(path),
            )
          )
            open();
          else frame?.replaceManifest(manifest);
          return;
        }
      }
    },
    setTheme(next: SandboxTheme): void {
      theme = next;
      frame?.setTheme(next);
    },
  };
}
