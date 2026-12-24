import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { SandboxArtifactBridge } from "@traycer-clients/shared/platform/sandbox-artifacts";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type {
  ArtifactManifest,
  ArtifactServerOptions,
} from "@/lib/sandbox/artifact-serving";
import type { CanvasMode } from "@/lib/sandbox/canvas-bridge";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { CanvasBoardFrame, type CanvasFrameEvents } from "../canvas-frame";

const { servers } = vi.hoisted(() => ({
  servers: [] as ArtifactServerOptions[],
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
// The nonce a served page is proven by, so the test can speak for that page.
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/sandbox/artifact-serving")>();
  class SpyArtifactServer extends actual.ArtifactServer {
    constructor(options: ArtifactServerOptions) {
      servers.push(options);
      super(options);
    }
  }
  return { ...actual, ArtifactServer: SpyArtifactServer };
});

const BOARD = "boards/a.html";
const TITLE = "Board A";

afterEach(cleanup);

function runnerHost(): IRunnerHost {
  const bridge: SandboxArtifactBridge = {
    policySource: "traycer-sandbox:",
    artifactOrigin: ({ artifactId }) =>
      `traycer-sandbox://artifact-${artifactId}`,
    register: () => Promise.resolve(),
    unregister: () => Promise.resolve(),
    onRequest: () => ({ dispose: () => undefined }),
    onCancel: () => ({ dispose: () => undefined }),
    respond: () => Promise.resolve(),
  };
  const host = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const proto = Object.getPrototypeOf(host) as object;
  return Object.assign(Object.create(proto) as IRunnerHost, host, {
    sandboxArtifacts: bridge,
  });
}

// The same reader across heads, as the live source keeps one per artifact.
const readSpan = () => Promise.resolve({ unavailable: "missing" } as const);

/** A manifest head: the board's own bytes plus a sibling file other writes move. */
function artifactSource(
  entrySha256: string,
  siblingSha256: string,
  extraFiles: Record<string, string>,
): SandboxSource {
  const file = (sha256: string) => ({
    sha256,
    byteLength: 0,
    mediaType: "text/html",
    status: "published" as const,
  });
  const manifest: ArtifactManifest = {
    files: {
      [BOARD]: file(entrySha256),
      "boards/b.html": file(siblingSha256),
      ...Object.fromEntries(
        Object.entries(extraFiles).map(([path, sha]) => [path, file(sha)]),
      ),
    },
  };
  return {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas-art",
    treePath: "",
    entryPath: BOARD,
    manifest,
    readSpan,
    resolveOutsideReference: () => null,
  };
}

describe("<CanvasBoardFrame /> reloads", () => {
  const host = runnerHost();
  const events: CanvasFrameEvents = {
    onBridge: () => undefined,
    onStatus: () => undefined,
    onEditPointer: () => undefined,
  };

  function tree(
    source: SandboxSource,
    frameEvents: CanvasFrameEvents,
    navigation: { search: string; hash: string; visit: number } | undefined,
  ) {
    return (
      <RunnerHostContext.Provider value={host}>
        <CanvasBoardFrame
          path={BOARD}
          title={TITLE}
          source={source}
          events={frameEvents}
          fullscreen={false}
          mode="edit"
          navigation={navigation}
        />
      </RunnerHostContext.Provider>
    );
  }

  it("keeps the mounted document when only another file moved the manifest head, and replaces it when the board's own bytes changed", async () => {
    const view = render(
      tree(artifactSource("entry-1", "sibling-1", {}), events, undefined),
    );
    const mounted = await screen.findByTitle(TITLE);

    view.rerender(
      tree(artifactSource("entry-1", "sibling-2", {}), events, undefined),
    );
    expect(screen.getByTitle(TITLE)).toBe(mounted);

    view.rerender(
      tree(artifactSource("entry-2", "sibling-2", {}), events, undefined),
    );
    await waitFor(() => expect(screen.getByTitle(TITLE)).not.toBe(mounted));
  });

  it("replaces the document when a non-html file under boards/ changed, since the board may read it", async () => {
    const view = render(
      tree(
        artifactSource("entry-1", "sibling-1", { "boards/theme.css": "css-1" }),
        events,
        undefined,
      ),
    );
    const mounted = await screen.findByTitle(TITLE);

    view.rerender(
      tree(
        artifactSource("entry-1", "sibling-1", { "boards/theme.css": "css-2" }),
        events,
        undefined,
      ),
    );

    await waitFor(() => expect(screen.getByTitle(TITLE)).not.toBe(mounted));
  });

  it("remounts instead of navigating the stale document when a query change arrives after an in-place adoption", async () => {
    const adopting: CanvasFrameEvents = {
      ...events,
      sourceAdopted: () => true,
    };
    const view = render(
      tree(artifactSource("entry-1", "sibling-1", {}), adopting, undefined),
    );
    const mounted = await screen.findByTitle(TITLE);

    view.rerender(
      tree(artifactSource("entry-2", "sibling-1", {}), adopting, undefined),
    );
    expect(screen.getByTitle(TITLE)).toBe(mounted);

    view.rerender(
      tree(artifactSource("entry-2", "sibling-1", {}), adopting, {
        search: "?v=2",
        hash: "",
        visit: 1,
      }),
    );
    await waitFor(() => expect(screen.getByTitle(TITLE)).not.toBe(mounted));
  });
});

describe("<CanvasBoardFrame /> while a changed board loads", () => {
  const host = runnerHost();
  const events: CanvasFrameEvents = {
    onBridge: () => undefined,
    onStatus: () => undefined,
    onEditPointer: () => undefined,
  };

  /** Board A, ready, and then given `next` under `mode`; how many pages stay. */
  async function pagesAfter(
    next: SandboxSource,
    before: CanvasMode,
    after: CanvasMode,
  ): Promise<number> {
    const tree = (source: SandboxSource, mode: CanvasMode) => (
      <RunnerHostContext.Provider value={host}>
        <CanvasBoardFrame
          path={BOARD}
          title={TITLE}
          source={source}
          events={events}
          fullscreen={false}
          mode={mode}
        />
      </RunnerHostContext.Provider>
    );
    const view = render(tree(artifactSource("entry-1", "b", {}), before));
    const first = await screen.findByTitle<HTMLIFrameElement>(TITLE);
    const data = {
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: servers.at(-1)?.document.nonce, height: 100 },
    };
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data, source: first.contentWindow }),
      );
    });
    view.rerender(tree(next, before));
    if (after !== before) view.rerender(tree(next, after));
    await waitFor(() => expect(screen.getByTitle(TITLE)).not.toBe(first));
    expect(first.isConnected).toBe(
      view.container.querySelectorAll("iframe").length === 2,
    );
    return view.container.querySelectorAll("iframe").length;
  }

  it("keeps the page it had", async () => {
    const next = artifactSource("entry-2", "b", {});
    expect(await pagesAfter(next, "edit", "edit")).toBe(2);
  });

  it("does not keep the page of a board that is played, or played from then on", async () => {
    const next = artifactSource("entry-2", "b", {});
    expect(await pagesAfter(next, "play", "play")).toBe(1);
    cleanup();
    expect(await pagesAfter(next, "edit", "play")).toBe(1);
  });

  it("does not keep a page for a version without the board's file", async () => {
    const next = artifactSource("entry-2", "b", {});
    if (next.kind !== "artifact") throw new Error("not an artifact");
    const files = { "boards/b.html": next.manifest.files["boards/b.html"] };
    expect(
      await pagesAfter({ ...next, manifest: { files } }, "edit", "edit"),
    ).toBe(1);
  });

  it("does not keep another board's page", async () => {
    const next = artifactSource("entry-2", "b", {});
    if (next.kind !== "artifact") throw new Error("not an artifact");
    expect(
      await pagesAfter({ ...next, entryPath: "boards/b.html" }, "edit", "edit"),
    ).toBe(1);
  });
});
