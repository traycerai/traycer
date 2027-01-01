import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { HtmlArtifactFrame } from "@/components/html-artifact/html-artifact-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  NO_OUTSIDE_REFERENCE,
  type ArtifactManifest,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real `HtmlArtifactFrame` filling a fixed-height tile with a tall one-page
 * artifact, and a probe that replaces the artifact's bytes the way an edit
 * does: a new manifest whose page has a new hash, which the frame loads as a
 * fresh document. jsdom has no layout and no scrolling document, so only a
 * browser can say where the reader is on the document that replaces the one
 * they were reading.
 *
 * Every section is a fixed height, so each edit's effect on the page's height
 * is exactly what the edit adds.
 */
const ARTIFACT_ID = "scroll-restore-artifact";
const FRAME_TITLE = "Scroll restore page";
const ENTRY_PATH = "index.html";
const TILE_HEIGHT_PX = 480;
const SECTION_COUNT = 40;
const SECTION_HEIGHT_PX = 300;
const INSERTED_HEIGHT_PX = 900;

type Version = "base" | "inserted" | "retexted";

const SHA_OF: Record<Version, string> = {
  base: "a".repeat(64),
  inserted: "b".repeat(64),
  retexted: "c".repeat(64),
};

/** What an edit that changes every block's text reads instead of the original. */
function words(version: Version): string {
  return version === "retexted" ? "Rewritten" : "Original";
}

function pageHtml(version: Version): string {
  const sections = Array.from({ length: SECTION_COUNT }, (_, index) => {
    const number = String(index + 1);
    return `<section><h2>${words(version)} heading ${number}</h2><p>${words(version)} body of section ${number}, which no other section repeats.</p></section>`;
  }).join("");
  // The marker is out of flow, so it proves the document is the edited one
  // without adding to the page's height.
  const marker =
    version === "base"
      ? ""
      : `<div id="edited-marker" style="position:fixed;right:0;bottom:0">Edited</div>`;
  const inserted =
    version === "inserted"
      ? `<div id="inserted" style="height:${String(INSERTED_HEIGHT_PX)}px">Inserted above everything</div>`
      : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{font:16px/1.4 sans-serif}section{box-sizing:border-box;height:${String(SECTION_HEIGHT_PX)}px;overflow:hidden;padding:16px}h2{margin:0 0 12px;font-size:24px}p{margin:0}</style></head><body>${inserted}${sections}${marker}</body></html>`;
}

const encoder = new TextEncoder();
const bytesOf = new Map<string, Uint8Array>();
const manifestOf: Record<Version, ArtifactManifest> = {
  base: manifestFor("base"),
  inserted: manifestFor("inserted"),
  retexted: manifestFor("retexted"),
};

function manifestFor(version: Version): ArtifactManifest {
  const bytes = encoder.encode(pageHtml(version));
  bytesOf.set(SHA_OF[version], bytes);
  return {
    files: {
      [ENTRY_PATH]: {
        sha256: SHA_OF[version],
        byteLength: bytes.length,
        mediaType: "text/html",
        status: "local-only",
      },
    },
  };
}

const readSpan: ArtifactReadSpan = (hash, offset, length, signal) => {
  signal.throwIfAborted();
  const bytes = bytesOf.get(hash);
  if (bytes === undefined) return Promise.resolve({ unavailable: "missing" });
  return Promise.resolve({
    bytes: bytes.slice(offset, offset + length),
    totalBytes: bytes.length,
    mediaType: "text/html",
  });
};

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}
type ConcealMode = "shown" | "visibility" | "display";

interface ScrollRestoreProbe {
  readonly serve: (url: string) => Promise<ServedFile>;
  /** Loads the edited version of the artifact. */
  readonly edit: (version: "inserted" | "retexted") => void;
  /** Conceals or reveals the frame the way pane tab / top-level switches do. */
  readonly conceal: (mode: ConcealMode) => void;
  /** How many scroll reports the app has received from the page. */
  readonly reports: () => number;
}
interface ProbeWindow extends Window {
  __scrollRestoreProbe?: ScrollRestoreProbe;
}
const probeWindow: ProbeWindow = window;

const SPAN_BYTES = 4 * 1024 * 1024;

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Native handlers reach the page through requests; this one is reached by `serve`. */
class FixtureArtifactBridge implements SandboxArtifactBridge {
  readonly policySource = null;
  readonly workerServing = null;
  private readonly handlers = new Set<
    (request: SandboxArtifactRequest) => void
  >();
  private readonly replies = new Map<
    string,
    (reply: SandboxArtifactReply) => void
  >();
  private requestCounter = 0;

  artifactOrigin({ artifactId, mountId }: SandboxArtifactOriginParts): string {
    return `https://artifact-${artifactId}--${mountId}.traycer-artifact.invalid`;
  }
  register(): Promise<void> {
    return Promise.resolve();
  }
  unregister(): Promise<void> {
    return Promise.resolve();
  }
  onRequest(handler: (request: SandboxArtifactRequest) => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }
  onCancel(_handler: (cancel: SandboxArtifactCancel) => void): Disposable {
    return { dispose: () => undefined };
  }
  respond(reply: SandboxArtifactReply): Promise<void> {
    this.replies.get(reply.requestId)?.(reply);
    this.replies.delete(reply.requestId);
    return Promise.resolve();
  }

  private ask(mountId: string, path: string, offset: number) {
    const requestId = `scroll-restore-${String((this.requestCounter += 1))}`;
    return new Promise<SandboxArtifactReply>((resolve) => {
      this.replies.set(requestId, resolve);
      for (const handler of this.handlers)
        handler({ requestId, mountId, path, offset, length: SPAN_BYTES });
    });
  }

  async serve(url: string): Promise<ServedFile> {
    const address = parseArtifactAddress(url);
    if (address === null)
      return { status: 404, mediaType: "text/plain", base64: "" };
    const chunks: Uint8Array[] = [];
    let offset = 0;
    for (;;) {
      const reply = await this.ask(address.mountId, address.path, offset);
      if (reply.kind === "unavailable")
        return { status: reply.status, mediaType: "text/plain", base64: "" };
      chunks.push(reply.bytes);
      offset += reply.bytes.length;
      if (offset >= reply.totalBytes || reply.bytes.length === 0) {
        const whole = new Uint8Array(offset);
        let at = 0;
        for (const chunk of chunks) {
          whole.set(chunk, at);
          at += chunk.length;
        }
        return {
          status: 200,
          mediaType: reply.mediaType,
          base64: base64Of(whole),
        };
      }
    }
  }
}
const artifactBridge = new FixtureArtifactBridge();

const mockRunnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: "scroll-restore-host",
    websocketUrl: "ws://127.0.0.1:9/scroll-restore",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
// The mock declares `sandboxArtifacts` as null; a browser has no native scheme,
// so the frame would show the desktop-only placeholder instead of the page.
const runnerHost: IRunnerHost = Object.assign(
  Object.create(MockRunnerHost.prototype) as IRunnerHost,
  mockRunnerHost,
  { sandboxArtifacts: artifactBridge },
);

const queryClient = createPageQueryClient();

function sourceOf(version: Version) {
  return {
    kind: "artifact",
    artifactId: ARTIFACT_ID,
    treePath: "",
    entryPath: ENTRY_PATH,
    manifest: manifestOf[version],
    readSpan,
    resolveOutsideReference: NO_OUTSIDE_REFERENCE,
  } as const;
}
const sources = {
  base: sourceOf("base"),
  inserted: sourceOf("inserted"),
  retexted: sourceOf("retexted"),
};

const container = document.getElementById("root");
if (container === null) throw new Error("fixture root missing");
const root = createRoot(container);

let currentVersion: Version = "base";
let currentMode: ConcealMode = "shown";

function render(): void {
  const paneVisible = currentMode !== "display";
  const tabSelected = currentMode !== "visibility";
  const wrapperClasses: Record<ConcealMode, string | undefined> = {
    shown: undefined,
    visibility: "invisible pointer-events-none",
    display: "hidden pointer-events-none",
  };
  const wrapperClass = wrapperClasses[currentMode];
  root.render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <PaneVisibilityContext value={paneVisible}>
            <TabBodySelectedContext value={tabSelected}>
              <div
                data-testid="frame-wrapper"
                className={wrapperClass}
                style={{ height: TILE_HEIGHT_PX }}
              >
                <HtmlArtifactFrame
                  source={sources[currentVersion]}
                  title={FRAME_TITLE}
                />
              </div>
            </TabBodySelectedContext>
          </PaneVisibilityContext>
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

// The app receives the page's reports as messages on this window.
let reportCount = 0;
window.addEventListener("message", (event: MessageEvent<unknown>) => {
  const data = event.data;
  if (typeof data !== "object" || data === null) return;
  if (!("method" in data) || data.method !== "traycer/notifications/html-view")
    return;
  if (!("params" in data)) return;
  const params = data.params;
  if (typeof params === "object" && params !== null && "scroll" in params)
    reportCount += 1;
});

probeWindow.__scrollRestoreProbe = {
  serve: (url) => artifactBridge.serve(url),
  edit: (version) => {
    currentVersion = version;
    render();
  },
  conceal: (mode) => {
    currentMode = mode;
    render();
  },
  reports: () => reportCount,
};
render();
