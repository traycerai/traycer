import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { HtmlArtifactFrame } from "@/components/html-artifact/html-artifact-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkerSandboxArtifacts } from "@/lib/sandbox/artifact-pages/worker-artifacts";
import {
  NO_OUTSIDE_REFERENCE,
  type ArtifactManifest,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { setArtifactPages } from "@/lib/sandbox/artifact-serving/artifact-address";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real `HtmlArtifactFrame` over the real `WorkerSandboxArtifacts`: a
 * two-page artifact served by the worker on its own address. The hold query
 * parameter delays the file read so a spec can observe the loading state.
 */
interface ArtifactFrameProbe {
  release(): void;
  /** How many reads of the held file are waiting now. */
  waiting(): number;
}

declare global {
  interface Window {
    __artifactFrame?: ArtifactFrameProbe;
  }
}

const page = (title: string, link: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><h1>${title}</h1><p><a href="${link}">Other page</a></p><img src="picture.svg" alt=""></body></html>`;
const FILES: Readonly<Record<string, readonly [string, string]>> = {
  "index.html": ["text/html", page("First page", "second.html")],
  "second.html": ["text/html", page("Second page", "index.html")],
  "style.css": ["text/css", "h1 { color: rgb(1, 2, 3) }"],
  "picture.svg": [
    "image/svg+xml",
    '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>',
  ],
};
const bytes = new Map(
  Object.entries(FILES).map(([path, [, text]]) => [
    path,
    new TextEncoder().encode(text),
  ]),
);
const manifest: ArtifactManifest = {
  files: Object.fromEntries(
    Object.entries(FILES).map(([path, [mediaType]]) => [
      path,
      {
        // The fixture's own reader looks a file up by its path.
        sha256: path,
        byteLength: bytes.get(path)?.byteLength ?? 0,
        mediaType,
        status: "local-only",
      },
    ]),
  ),
};

let held: string | null = null;
let waiting: (() => void)[] = [];
const readSpan: ArtifactReadSpan = async (path, offset, length, signal) => {
  if (path === held) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  signal.throwIfAborted();
  const file = bytes.get(path);
  if (file === undefined) return { unavailable: "missing" };
  return {
    bytes: file.slice(offset, offset + length),
    totalBytes: file.byteLength,
    mediaType: FILES[path][0],
  };
};
window.__artifactFrame = {
  release: () => {
    held = null;
    for (const resolve of waiting) resolve();
    waiting = [];
  },
  waiting: () => waiting.length,
};

setArtifactPages(`http://*.localhost:${window.location.port}`);
const mockRunnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: "artifact-pages-host",
    websocketUrl: "ws://127.0.0.1:9/artifact-pages",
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
const runnerHost: IRunnerHost = Object.assign(
  Object.create(MockRunnerHost.prototype) as IRunnerHost,
  mockRunnerHost,
  { sandboxArtifacts: new WorkerSandboxArtifacts() },
);

const container = document.getElementById("root");
if (container === null) throw new Error("fixture root missing");
if (new URLSearchParams(window.location.search).has("hold"))
  held = "picture.svg";
createRoot(container).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <TooltipProvider>
        <div style={{ height: 700 }}>
          <HtmlArtifactFrame
            source={{
              kind: "artifact",
              artifactId: "0b9c1f2e-1111-4222-8333-444455556666",
              treePath: "site",
              entryPath: "index.html",
              manifest,
              readSpan,
              resolveOutsideReference: NO_OUTSIDE_REFERENCE,
            }}
            title="Artifact pages"
          />
        </div>
      </TooltipProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
