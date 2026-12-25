import type { MediaScene } from "../protocol";
import { tell } from "./app";
import { setViewport } from "./canvas";
import { mountFiles } from "./files";
import { make } from "./view";

function player(kind: "video" | "audio"): HTMLMediaElement {
  const media = make(kind, "media");
  media.controls = true;
  media.preload = "metadata";
  if (media instanceof HTMLVideoElement) media.playsInline = true;
  return media;
}

/** An image, a video or a recording, read in spans as it plays. */
export function showMedia(scene: MediaScene, root: HTMLElement) {
  const mount = mountFiles(scene.source, scene.theme, {
    nonce: crypto.randomUUID(),
  });
  const kind = scene.mediaType.split("/", 1)[0];
  const media =
    kind === "video" || kind === "audio" ? player(kind) : make("img", "media");
  if (media instanceof HTMLImageElement) media.alt = scene.title;
  else media.setAttribute("aria-label", scene.title);
  setViewport(
    "width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=8, user-scalable=yes",
  );
  media.addEventListener("error", () => tell({ type: "media-failed" }));
  const stage = make("div", "stage");
  stage.style.minHeight = `${scene.size.height}px`;
  stage.append(media);
  root.append(stage);
  const address = mount.address(scene.path);
  if (address === null) tell({ type: "media-failed" });
  else media.src = address;
  return { receive: (): void => undefined, setTheme: (): void => undefined };
}
