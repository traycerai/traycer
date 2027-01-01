import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { TileFindOwnerBridge } from "@/components/epic-canvas/tile-find/tile-find-owner-bridge";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useTileFindStore } from "@/stores/tile-find";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

// What the in-app search fixtures share: an artifact's files served to real
// sandboxed frames, inside the app's key handling and find-bar ownership.

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}

export interface PageFindProbe {
  /** Answers the frame's requests, which the spec routes back to the page. */
  readonly serve: (url: string) => Promise<ServedFile>;
  /** Shows these files, as a first load or as the artifact being rewritten. */
  readonly show: (files: Readonly<Record<string, string>>) => void;
}

declare global {
  interface Window {
    __pageFind?: PageFindProbe;
  }
}

/** The files on show as an artifact records them, which also serves as a manifest. */
export interface FixtureManifest {
  readonly files: Record<string, ArtifactObjectRef>;
}

const bytesBySha = new Map<string, Uint8Array>();

function manifestOf(files: Readonly<Record<string, string>>): FixtureManifest {
  return {
    files: Object.fromEntries(
      Object.entries(files).map(([path, text]): [string, ArtifactObjectRef] => {
        const bytes = new TextEncoder().encode(text);
        const sha256 = String(bytesBySha.size + 1).padStart(64, "0");
        bytesBySha.set(sha256, bytes);
        return [
          path,
          {
            sha256,
            byteLength: bytes.length,
            mediaType: "text/html",
            status: "local-only",
          },
        ];
      }),
    ),
  };
}

export const readSpan: ArtifactReadSpan = (hash, offset, length, signal) => {
  signal.throwIfAborted();
  const bytes = bytesBySha.get(hash);
  if (bytes === undefined) return Promise.resolve({ unavailable: "missing" });
  return Promise.resolve({
    bytes: bytes.slice(offset, offset + length),
    totalBytes: bytes.length,
    mediaType: "text/html",
  });
};

/** Native handlers reach the page through requests; this one is reached by `serve`. */
class FixtureArtifactBridge implements SandboxArtifactBridge {
  readonly workerServing = null;
  readonly policySource = null;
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

  private ask(mountId: string, path: string): Promise<SandboxArtifactReply> {
    const requestId = `page-find-${String((this.requestCounter += 1))}`;
    return new Promise((resolve) => {
      this.replies.set(requestId, resolve);
      for (const handler of this.handlers)
        handler({
          requestId,
          mountId,
          path,
          offset: 0,
          // Fixture pages are far smaller than one span.
          length: 1024 * 1024,
        });
    });
  }

  async serve(url: string): Promise<ServedFile> {
    const address = parseArtifactAddress(url);
    if (address === null)
      return { status: 404, mediaType: "text/plain", base64: "" };
    const reply = await this.ask(address.mountId, address.path);
    if (reply.kind === "unavailable")
      return { status: reply.status, mediaType: "text/plain", base64: "" };
    let binary = "";
    for (const byte of reply.bytes) binary += String.fromCharCode(byte);
    return { status: 200, mediaType: reply.mediaType, base64: btoa(binary) };
  }
}

/** Mounts `Surface` with the files the spec shows, once it has shown some. */
export function mountFindFixture(
  Surface: (props: { readonly manifest: FixtureManifest }) => ReactNode,
): void {
  const artifactBridge = new FixtureArtifactBridge();
  const mockRunnerHost = new MockRunnerHost({
    signInUrl: "http://127.0.0.1:9/sign-in",
    authnBaseUrl: "http://127.0.0.1:9",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  // The mock declares `sandboxArtifacts` as null; a browser has no native
  // scheme, so the frame would show the desktop-only placeholder instead.
  const runnerHost: IRunnerHost = Object.assign(
    Object.create(MockRunnerHost.prototype) as IRunnerHost,
    mockRunnerHost,
    { sandboxArtifacts: artifactBridge },
  );

  /**
   * Marks the page while a tile is Find's target. The find key does nothing
   * before then, and is not kept for later.
   */
  function FindTargetMark(): ReactNode {
    const hasTarget = useTileFindStore((state) => state.activeOwner !== null);
    return hasTarget ? <span data-find-target="" /> : null;
  }

  function Fixture(): ReactNode {
    const router = useRouter();
    const [manifest, setManifest] = useState<FixtureManifest | null>(null);
    useEffect(() => {
      window.__pageFind = {
        serve: (url) => artifactBridge.serve(url),
        show: (files) => setManifest(manifestOf(files)),
      };
    }, []);
    return (
      <KeybindingProvider router={router as never}>
        <TileFindOwnerBridge />
        <FindTargetMark />
        <button type="button" id="outside">
          Outside the tile
        </button>
        <div style={{ height: "calc(100vh - 32px)" }}>
          {manifest === null ? null : <Surface manifest={manifest} />}
        </div>
      </KeybindingProvider>
    );
  }

  const router = createRouter({
    routeTree: createRootRoute({ component: Fixture }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const root = document.getElementById("root");
  if (root === null) throw new Error("fixture page has no #root");
  createRoot(root).render(
    <QueryClientProvider client={createPageQueryClient()}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}
