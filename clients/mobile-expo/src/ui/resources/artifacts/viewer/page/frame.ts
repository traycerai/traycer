import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import {
  SandboxBridgeHost,
  type SandboxBridgeEvents,
  type SandboxDisplayMode,
  type SandboxHostContext,
  type SandboxServedPages,
} from "@/lib/sandbox/bridge-host";
import type { SandboxTheme } from "@/lib/sandbox/theme-map";
import type { ViewerSource } from "../protocol";
import { nextId, tell } from "./app";
import { mountFiles, type Mount } from "./files";

const links = new Map<number, (opened: boolean) => void>();
export function settleLink(id: number, opened: boolean): void {
  const settle = links.get(id);
  links.delete(id);
  settle?.(opened);
}

function contextOf(
  theme: SandboxTheme,
  displayMode: SandboxDisplayMode,
): SandboxHostContext {
  return {
    theme: theme.colorScheme,
    styles: { variables: theme.variables },
    displayMode,
    availableDisplayModes: ["inline"],
    platform: "mobile",
  };
}

const ignore = (): void => undefined;

export interface FrameOptions {
  readonly source: ViewerSource;
  readonly theme: SandboxTheme;
  readonly entryPath: string;
  readonly title: string;
  readonly displayMode: SandboxDisplayMode;
  /** An html page a reader moves between; `null` for a canvas board. */
  readonly pages: Omit<SandboxServedPages, "treePath"> | null;
  readonly events: Pick<
    SandboxBridgeEvents,
    | "onStatus"
    | "onHtmlZoom"
    | "onHtmlScroll"
    | "onArtifactLink"
    | "onRelativeLink"
    | "onPageError"
    | "onTextSelection"
  >;
}

export interface Frame {
  readonly element: HTMLIFrameElement;
  readonly bridge: SandboxBridgeHost;
  /** Loads another page of the artifact; false when it has no address. */
  readonly go: (path: string) => boolean;
  readonly replaceManifest: Mount["replaceManifest"];
  readonly setTheme: (theme: SandboxTheme) => void;
  readonly dispose: () => void;
}

/** The sandboxed document an artifact page or a canvas board runs in. */
export function openFrame(options: FrameOptions): Frame | null {
  const { source, theme, pages, events, displayMode } = options;
  const nonce = crypto.randomUUID();
  const mount = mountFiles(source, theme, {
    canvas: true,
    canvasLinks: pages === null ? undefined : "native",
    nonce,
  });
  const address = mount.address(options.entryPath);
  if (address === null) {
    mount.dispose();
    return null;
  }
  const element = document.createElement("iframe");
  element.title = options.title;
  element.setAttribute("sandbox", "allow-scripts allow-forms");
  element.allow = "fullscreen *";
  element.referrerPolicy = "no-referrer";
  let link: number | null = null;
  const bridge = new SandboxBridgeHost({
    document: {
      kind: "served",
      canvas: true,
      nonce,
      forwardedShortcuts: [],
      pages: pages === null ? null : { ...pages, treePath: source.treePath },
    },
    hostContext: contextOf(theme, displayMode),
    hostVersion: "lab",
    post: (message) => element.contentWindow?.postMessage(message, "*"),
    events: {
      ...events,
      onStatus(status) {
        if (status === "disposed" && link !== null) {
          tell({ type: "link-gone", id: link });
          settleLink(link, false);
        }
        events.onStatus(status);
      },
      onOpenLink: (url) =>
        new Promise((resolve) => {
          const id = nextId();
          link = id;
          links.set(id, (opened) => {
            link = null;
            resolve(opened);
          });
          tell({ type: "link", id, url });
        }),
      onSize({ height }) {
        if (pages !== null && height !== null) tell({ type: "height", height });
      },
      onShortcut: ignore,
      onRequestTeardown: ignore,
      onScrollGesture: ignore,
      onWheel: ignore,
    },
    appRequests: null,
  });
  const receive = (event: MessageEvent<unknown>): void => {
    if (event.source === element.contentWindow) bridge.receive(event.data);
  };
  const loaded = (): void => bridge.frameLoaded();
  window.addEventListener("message", receive);
  element.addEventListener("load", loaded);
  element.src = address;
  return {
    element,
    bridge,
    go(path) {
      const next = mount.address(path);
      if (next === null) return false;
      bridge.cancelArtifactLinkReads();
      element.src = next;
      return true;
    },
    replaceManifest: mount.replaceManifest,
    setTheme: (next) => bridge.updateHostContext(contextOf(next, displayMode)),
    dispose() {
      window.removeEventListener("message", receive);
      element.removeEventListener("load", loaded);
      bridge.dispose();
      element.remove();
      mount.dispose();
    },
  };
}

export function filesChanged(
  before: ArtifactManifest,
  after: ArtifactManifest,
  matters: (path: string) => boolean,
): boolean {
  const paths = new Set([
    ...Object.keys(before.files),
    ...Object.keys(after.files),
  ]);
  const hashOf = (manifest: ArtifactManifest, path: string): string | null =>
    Object.hasOwn(manifest.files, path) ? manifest.files[path].sha256 : null;
  return [...paths].some(
    (path) => matters(path) && hashOf(before, path) !== hashOf(after, path),
  );
}
