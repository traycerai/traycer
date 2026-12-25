import { resolveCanvasBoardLink } from "@/components/canvas-artifact/canvas-links";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { SandboxTheme } from "@/lib/sandbox/theme-map";
import type { BoardScene, ToViewer } from "../protocol";
import { tell } from "./app";
import { boardReads, setViewport } from "./canvas";
import { filesChanged, openFrame, type Frame } from "./frame";
import { make } from "./view";

/** One board on its own, always in play. */
export function showBoard(scene: BoardScene, root: HTMLElement) {
  const { destination, size } = scene;
  const { w, h } = scene.frame;
  let { theme } = scene;
  let manifest: ArtifactManifest = scene.source.manifest;
  let frame: Frame | null = null;
  const across = size.width / w;
  const zoom = scene.fill ? across : Math.min(across, size.height / h);
  setViewport(
    `width=${Math.max(200, Math.round(size.width / zoom))}, initial-scale=${zoom}, minimum-scale=${Math.max(0.1, Math.min(zoom, across))}, maximum-scale=${Math.max(4, zoom)}, user-scalable=yes`,
  );
  const stage = make("div", "stage");
  stage.style.minHeight = `${size.height / zoom}px`;
  const box = make("div", "single");
  box.style.width = `${w}px`;
  box.style.height = `${h}px`;
  stage.append(box);
  root.append(stage);

  function open(): void {
    frame?.dispose();
    const opened = openFrame({
      source: { ...scene.source, manifest },
      theme,
      entryPath: destination.path,
      title: scene.title,
      displayMode: "fullscreen",
      pages: null,
      events: {
        onStatus(status) {
          tell({ type: "status", board: destination.path, status });
          if (status !== "ready" || opened === null) return;
          void opened.bridge.setMode("play");
          if (destination.search !== "" || destination.hash !== "")
            void opened.bridge.navigateCanvas(destination);
        },
        onRelativeLink(href) {
          const target = resolveCanvasBoardLink(
            destination.path,
            href,
            scene.paths,
          );
          if (target === null) return;
          if (target.path === destination.path)
            void frame?.bridge.navigateCanvas(target);
          else tell({ type: "board-link", destination: target });
        },
        onPageError: (error) =>
          tell({ type: "error", path: destination.path, error }),
      },
    });
    frame = opened;
    if (frame === null)
      tell({
        type: "status",
        board: destination.path,
        status: "crashed",
      });
    else box.append(frame.element);
  }
  open();

  return {
    receive(message: ToViewer): void {
      if (message.type !== "manifest") return;
      const before = manifest;
      manifest = message.manifest;
      if (filesChanged(before, manifest, boardReads(destination.path))) open();
      else frame?.replaceManifest(manifest);
    },
    setTheme(next: SandboxTheme): void {
      theme = next;
      frame?.setTheme(next);
    },
  };
}
