import type { SandboxTheme } from "@/lib/sandbox/theme-map";
import type { ToViewer, ViewerScene } from "../protocol";
import { outsideReads, reads } from "./app";
import { showBoard } from "./board";
import { showCanvas } from "./canvas";
import { cancelFile, serveFile, type FileRequest } from "./files";
import { settleLink } from "./frame";
import { showHtml } from "./html";
import { showMedia } from "./media";
import { showSlides } from "./slides";

declare global {
  interface Window {
    /** Put in the page ahead of this script by the app. */
    viewerScene: ViewerScene;
    viewer: {
      receive: (message: string) => void;
      request: (request: FileRequest) => void;
      cancel: (requestId: string) => void;
    };
  }
}

function paint(theme: SandboxTheme): void {
  const { style } = document.documentElement;
  style.colorScheme = theme.colorScheme;
  style.background = theme.background ?? "";
  for (const [name, value] of Object.entries(theme.variables))
    style.setProperty(name, value);
}

function show(scene: ViewerScene, root: HTMLElement) {
  switch (scene.kind) {
    case "html":
      return showHtml(scene, root);
    case "canvas":
      return showCanvas(scene, root);
    case "board":
      return showBoard(scene, root);
    case "media":
      return showMedia(scene, root);
    case "slides":
      return showSlides(scene, root);
  }
}

const scene = window.viewerScene;
const root = document.createElement("main");
root.className = scene.kind;
paint(scene.theme);
document.body.append(root);
const shown = show(scene, root);

window.viewer = {
  request: (request) => void serveFile(request),
  cancel: cancelFile,
  receive(text) {
    const message: ToViewer = JSON.parse(text);
    switch (message.type) {
      case "read":
        reads.answer(message.id, message.reply);
        return;
      case "resolved":
        outsideReads.answer(message.id, message.reply);
        return;
      case "link":
        settleLink(message.id, message.opened);
        return;
      case "theme":
        paint(message.theme);
        shown.setTheme(message.theme);
        return;
      default:
        shown.receive(message);
    }
  },
};
