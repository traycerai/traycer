import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  SandboxFrame,
  type SandboxFrameProps,
  type SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import type {
  SandboxArtifactLink,
  SandboxBridgeHost,
} from "@/lib/sandbox/bridge-host";
import { artifactContentPolicy } from "@/lib/sandbox/mcp-csp";
import { sandboxLoaderBaseUrl } from "@/lib/sandbox/sandbox-url";
import { PAGE_INSET_TOP_VARIABLE } from "@/lib/sandbox/theme-map";
import {
  buildArtifactAddress,
  type ArtifactManifest,
  type ArtifactOutsideReferenceResolver,
  type ArtifactReadSpan,
  type ArtifactServerOptions,
} from "@/lib/sandbox/artifact-serving";
import { setArtifactPages } from "@/lib/sandbox/artifact-serving/artifact-address";
import { ArtifactPagesUnsupportedError } from "@/lib/sandbox/artifact-pages/worker-artifacts";
import { RunnerHostContext } from "@/providers/runner-host-context";

const { openLink, artifactServerCalls } = vi.hoisted(() => ({
  openLink: vi.fn(),
  artifactServerCalls: [] as ArtifactServerOptions[],
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
// A thin spy over the real class: every other test in this file still gets
// the genuine ArtifactServer behavior, while the mobile/Android tests below
// can read back the `document.policySource`/`document.csp` SandboxFrame
// actually built, rather than re-deriving them and asserting a tautology.
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/sandbox/artifact-serving")>();
  class SpyArtifactServer extends actual.ArtifactServer {
    constructor(options: ArtifactServerOptions) {
      artifactServerCalls.push(options);
      super(options);
    }
  }
  return { ...actual, ArtifactServer: SpyArtifactServer };
});

afterEach(() => {
  cleanup();
  openLink.mockReset();
  artifactServerCalls.length = 0;
});

/**
 * `treePath` is the POSIX-relative root inside the artifact's own file tree
 * ("" for a top-level artifact, e.g. "proof/nested" for one rooted deeper);
 * `entryPath` is the document served as the entry point ("index.html" by
 * default, or a loose file like "report.html"). Narrowed to the artifact
 * variant so a test can spread one call's result and override a single
 * field without disturbing the shared `manifest`/`readSpan`/
 * `resolveOutsideReference` identities `sameSource` also compares.
 */
function artifactSource(
  artifactId: string,
  treePath: string,
  entryPath: string,
): Extract<SandboxSource, { kind: "artifact" }> {
  const manifest: ArtifactManifest = {
    files: {
      [entryPath]: {
        sha256: "sha-stub",
        byteLength: 0,
        mediaType: "text/html",
        status: "published",
      },
    },
  };
  // Never actually invoked by these tests: jsdom does not load a custom
  // scheme's (or the Android https-reserved) iframe `src`, so no byte range
  // is ever requested through it.
  const readSpan: ArtifactReadSpan = () =>
    Promise.resolve({ unavailable: "missing" });
  const resolveOutsideReference: ArtifactOutsideReferenceResolver = () => null;
  return {
    kind: "artifact",
    artifactId,
    treePath,
    entryPath,
    manifest,
    readSpan,
    resolveOutsideReference,
  };
}

const DESKTOP_POLICY_SOURCE = "traycer-sandbox:";
const IOS_POLICY_SOURCE = "traycer-artifact:";
/** Android's own serving scheme is https, so it needs no extra CSP source. */
const ANDROID_POLICY_SOURCE = null;

/** Mirrors the real bridges' own `artifactOrigin` shape for each platform. */
function originFor(
  policySource: string | null,
  { artifactId, mountId }: SandboxArtifactOriginParts,
): string {
  if (policySource === null) {
    return `https://artifact-${artifactId}--${mountId}.traycer-artifact.invalid`;
  }
  // The desktop serves one site per artifact and names the mount in the path.
  return policySource === DESKTOP_POLICY_SOURCE
    ? `traycer-sandbox://artifact-${artifactId}`
    : `traycer-artifact://artifact-${artifactId}--${mountId}`;
}

interface FakeBridge extends SandboxArtifactBridge {
  readonly registered: string[];
  readonly unregistered: string[];
}

function createFakeBridge(policySource: string | null): FakeBridge {
  const registered: string[] = [];
  const unregistered: string[] = [];
  return {
    policySource,
    workerServing: null,
    artifactOrigin: (parts) => originFor(policySource, parts),
    registered,
    unregistered,
    register: (mountId) => {
      registered.push(mountId);
      return Promise.resolve();
    },
    unregister: (mountId) => {
      unregistered.push(mountId);
      return Promise.resolve();
    },
    onRequest: () => ({ dispose: () => undefined }),
    // Mechanical stub: these tests are about mount registration, not
    // cancellation, but a bridge value must still satisfy the interface.
    onCancel: () => ({ dispose: () => undefined }),
    respond: (_reply: SandboxArtifactReply) => Promise.resolve(),
  };
}

function desktopFakeBridge(): FakeBridge {
  return createFakeBridge(DESKTOP_POLICY_SOURCE);
}

function hostWith(bridge: SandboxArtifactBridge | null): IRunnerHost {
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

function artifactFrame(options: {
  readonly source: SandboxSource;
  readonly title: string;
  readonly onBridge: ((bridge: SandboxBridgeHost | null) => void) | null;
  readonly pageInsetTop?: number;
  readonly pageNavigation?: SandboxFrameProps["pageNavigation"];
  readonly onArtifactLink?: SandboxFrameProps["onArtifactLink"];
  readonly onStatus?: SandboxFrameProps["onStatus"];
}) {
  return (
    <SandboxFrame
      source={options.source}
      kind="page"
      title={options.title}
      appName={null}
      networkPolicy="https-only"
      appCsp={null}
      permissions={[]}
      appRequests={null}
      className=""
      height={null}
      onSize={() => undefined}
      onStatus={options.onStatus ?? (() => undefined)}
      onRequestTeardown={() => undefined}
      displayMode="inline"
      pageNavigation={options.pageNavigation ?? null}
      onArtifactLink={options.onArtifactLink}
      pageInsetTop={options.pageInsetTop}
      onBridge={options.onBridge}
      ref={null}
    />
  );
}

describe("<SandboxFrame /> artifact source, with a runner host that serves artifacts", () => {
  it("registers a mount through the runner host's artifact bridge and points the iframe at its address", async () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );

    const iframe = await screen.findByTitle("Artifact page");
    expect(bridge.registered).toHaveLength(1);
    const [mountId] = bridge.registered;
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "myart",
          mountId,
        }),
        artifactId: "myart",
        mountId: mountId,
        treePath: "",
        path: "index.html",
      }),
    );
  });

  it("delegates fullscreen to the served page and nothing else", async () => {
    render(
      <RunnerHostContext.Provider value={hostWith(desktopFakeBridge())}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );

    const iframe = await screen.findByTitle("Artifact page");
    expect(iframe.getAttribute("allow")).toBe("fullscreen *");
  });

  it("hands over a live bridge once the mount is ready, not before", async () => {
    // Registration deliberately never resolves until the test says so, so
    // this can actually fail if the frame navigated (or handed over a
    // bridge) before the mount was ready, rather than merely racing it.
    let resolveRegister: () => void = () => undefined;
    const registered: string[] = [];
    const bridge: SandboxArtifactBridge = {
      policySource: DESKTOP_POLICY_SOURCE,
      workerServing: null,
      artifactOrigin: (parts) => originFor(DESKTOP_POLICY_SOURCE, parts),
      register: (mountId) =>
        new Promise((resolve) => {
          registered.push(mountId);
          resolveRegister = resolve;
        }),
      unregister: () => Promise.resolve(),
      onRequest: () => ({ dispose: () => undefined }),
      onCancel: () => ({ dispose: () => undefined }),
      respond: (_reply: SandboxArtifactReply) => Promise.resolve(),
    };
    const host = hostWith(bridge);
    const onBridge = vi.fn<(bridge: SandboxBridgeHost | null) => void>();
    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge,
        })}
      </RunnerHostContext.Provider>,
    );

    await Promise.resolve();
    expect(registered).toHaveLength(1);
    expect(screen.queryByTitle("Artifact page")).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
    expect(onBridge).not.toHaveBeenCalled();

    resolveRegister();
    await screen.findByTitle("Artifact page");
    await vi.waitFor(() => expect(onBridge).toHaveBeenCalled());
    expect(onBridge.mock.calls.at(-1)?.[0]).not.toBeNull();
  });

  it("unregisters the mount through the bridge when the frame unmounts", async () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    const { unmount } = render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );

    await screen.findByTitle("Artifact page");
    const [mountId] = bridge.registered;
    unmount();
    await vi.waitFor(() => expect(bridge.unregistered).toEqual([mountId]));
  });

  it("mounts a fresh server, with a fresh mount id, when the artifact id changes", async () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    const { rerender } = render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("first-art", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );
    await screen.findByTitle("Artifact page");
    const [firstMountId] = bridge.registered;

    rerender(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("second-art", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );
    await vi.waitFor(() => expect(bridge.registered).toHaveLength(2));
    const [, secondMountId] = bridge.registered;
    expect(secondMountId).not.toBe(firstMountId);
    await vi.waitFor(() => expect(bridge.unregistered).toContain(firstMountId));

    const iframe = await screen.findByTitle("Artifact page");
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "second-art",
          mountId: secondMountId,
        }),
        artifactId: "second-art",
        mountId: secondMountId,
        treePath: "",
        path: "index.html",
      }),
    );
  });

  it("includes a nested treePath in the artifact's served address", async () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "proof/nested", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );

    const iframe = await screen.findByTitle("Artifact page");
    const [mountId] = bridge.registered;
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "myart",
          mountId,
        }),
        artifactId: "myart",
        mountId: mountId,
        treePath: "proof/nested",
        path: "index.html",
      }),
    );
  });

  it("mounts a fresh server, with a fresh mount id, when only the treePath changes", async () => {
    // One source, reused and overridden on only `treePath`: a fresh call to
    // `artifactSource()` for the second render would also hand `sameSource`
    // a new manifest/readSpan/resolver identity, which alone would force a
    // remount and leave this test passing for the wrong reason.
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    const firstSource = artifactSource("myart", "", "index.html");
    const { rerender } = render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: firstSource,
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );
    await screen.findByTitle("Artifact page");
    const [firstMountId] = bridge.registered;

    rerender(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: { ...firstSource, treePath: "proof/nested" },
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );
    await vi.waitFor(() => expect(bridge.registered).toHaveLength(2));
    const [, secondMountId] = bridge.registered;
    expect(secondMountId).not.toBe(firstMountId);
    await vi.waitFor(() => expect(bridge.unregistered).toContain(firstMountId));

    const iframe = await screen.findByTitle("Artifact page");
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "myart",
          mountId: secondMountId,
        }),
        artifactId: "myart",
        mountId: secondMountId,
        treePath: "proof/nested",
        path: "index.html",
      }),
    );
  });

  it("serves a loose report.html as the entry document, not index.html", async () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "", "report.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );

    const iframe = await screen.findByTitle("Artifact page");
    const [mountId] = bridge.registered;
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "myart",
          mountId,
        }),
        artifactId: "myart",
        mountId: mountId,
        treePath: "",
        path: "report.html",
      }),
    );
  });

  it("mounts a fresh server, with a fresh mount id, when only the entryPath changes", async () => {
    // One source, reused and overridden on only `entryPath` - same reasoning
    // as the treePath-only test above. The manifest needs both documents
    // from the start, since it stays the same object across both renders.
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    const base = artifactSource("myart", "", "index.html");
    const firstSource: Extract<SandboxSource, { kind: "artifact" }> = {
      ...base,
      manifest: {
        files: {
          ...base.manifest.files,
          "report.html": {
            sha256: "sha-stub-report",
            byteLength: 0,
            mediaType: "text/html",
            status: "published",
          },
        },
      },
    };
    const { rerender } = render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: firstSource,
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );
    await screen.findByTitle("Artifact page");
    const [firstMountId] = bridge.registered;

    rerender(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: { ...firstSource, entryPath: "report.html" },
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );
    await vi.waitFor(() => expect(bridge.registered).toHaveLength(2));
    const [, secondMountId] = bridge.registered;
    expect(secondMountId).not.toBe(firstMountId);
    await vi.waitFor(() => expect(bridge.unregistered).toContain(firstMountId));

    const iframe = await screen.findByTitle("Artifact page");
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "myart",
          mountId: secondMountId,
        }),
        artifactId: "myart",
        mountId: secondMountId,
        treePath: "",
        path: "report.html",
      }),
    );
  });
});

/** A tree path of `length` characters, as folders of nearly equal names. */
function treePathOfLength(length: number): string {
  const folders = 4;
  const slashes = folders - 1;
  const width = Math.floor((length - slashes) / folders);
  const extra = length - slashes - width * folders;
  return Array.from({ length: folders }, (_, index) =>
    "a".repeat(index === folders - 1 ? width + extra : width),
  ).join("/");
}

const KEPT_PAGE = {
  path: "appendices.html",
  visit: 0,
  onNavigate: () => undefined,
  onPageMissing: () => undefined,
  onPageUnreachable: () => undefined,
};

describe("<SandboxFrame /> artifact source, when a remount cannot keep the reader's page", () => {
  it("opens the entry page of a remount whose tree path no longer fits the kept page, and leaves no failed mount registered", async () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    const first = artifactSource("myart", "short", "index.html");
    const longTree = treePathOfLength(1012);
    const onPageMissing = vi.fn<() => void>();
    const onNavigate = vi.fn<(path: string) => void>();
    const kept = { ...KEPT_PAGE, onPageMissing, onNavigate };
    const { rerender } = render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: first,
          title: "Artifact page",
          onBridge: null,
          pageNavigation: kept,
        })}
      </RunnerHostContext.Provider>,
    );
    await screen.findByTitle("Artifact page");

    rerender(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: { ...first, treePath: longTree },
          title: "Artifact page",
          onBridge: null,
          pageNavigation: kept,
        })}
      </RunnerHostContext.Provider>,
    );

    await vi.waitFor(() => expect(bridge.registered).toHaveLength(2));
    const [, mountId] = bridge.registered;
    const iframe = await screen.findByTitle("Artifact page");
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "myart",
          mountId,
        }),
        artifactId: "myart",
        mountId,
        treePath: longTree,
        path: "index.html",
      }),
    );
    // The kept page has no address there: the parent is told, once.
    expect(onPageMissing).toHaveBeenCalledTimes(1);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("stays on the page it shows when the page asked for has no address where the artifact sits, and opens the next one that has", async () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    const source = artifactSource("myart", "short", "index.html");
    const onPageMissing = vi.fn<() => void>();
    const pages = (path: string) => (
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source,
          title: "Artifact page",
          onBridge: null,
          pageNavigation: { ...KEPT_PAGE, path, onPageMissing },
        })}
      </RunnerHostContext.Provider>
    );
    const view = render(pages("index.html"));
    const iframe = await screen.findByTitle("Artifact page");
    const shown = iframe.getAttribute("src");

    view.rerender(pages(`${"a".repeat(1100)}.html`));

    expect(iframe.getAttribute("src")).toBe(shown);
    expect(onPageMissing).toHaveBeenCalledTimes(1);
    view.rerender(pages("second.html"));
    const [mountId] = bridge.registered;
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(DESKTOP_POLICY_SOURCE, {
          artifactId: "myart",
          mountId,
        }),
        artifactId: "myart",
        mountId,
        treePath: "short",
        path: "second.html",
      }),
    );
    expect(onPageMissing).toHaveBeenCalledTimes(1);
  });

  it("reports the frame crashed and registers no mount when not even the entry page fits", () => {
    const bridge = desktopFakeBridge();
    const host = hostWith(bridge);
    const onStatus = vi.fn<SandboxFrameProps["onStatus"]>();

    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", treePathOfLength(1020), "index.html"),
          title: "Artifact page",
          onBridge: null,
          pageNavigation: KEPT_PAGE,
          onStatus,
        })}
      </RunnerHostContext.Provider>,
    );

    expect(onStatus).toHaveBeenCalledWith("crashed");
    expect(bridge.registered).toEqual([]);
  });
});

describe("<SandboxFrame /> artifact source, with room kept for floating controls", () => {
  async function servedThemeVariables(
    pageInsetTop: number | undefined,
  ): Promise<Readonly<Record<string, string>> | undefined> {
    render(
      <RunnerHostContext.Provider value={hostWith(desktopFakeBridge())}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
          pageInsetTop,
        })}
      </RunnerHostContext.Provider>,
    );
    await screen.findByTitle("Artifact page");
    return artifactServerCalls.at(-1)?.document.theme.variables;
  }

  it("serves the page a theme that carries the room as a variable", async () => {
    const variables = await servedThemeVariables(44);

    expect(variables?.[PAGE_INSET_TOP_VARIABLE]).toBe("44px");
  });

  it.each([undefined, 0])(
    "serves no variable when the room is %s",
    async (pageInsetTop) => {
      const variables = await servedThemeVariables(pageInsetTop);

      expect(variables).toBeDefined();
      expect(variables?.[PAGE_INSET_TOP_VARIABLE]).toBeUndefined();
    },
  );
});

describe("<SandboxFrame /> artifact source, served over iOS's own scheme", () => {
  it("addresses the iframe and the document's base CSP by the bridge's own policy source, while the loader stays the bundled mobile path", async () => {
    const bridge = createFakeBridge(IOS_POLICY_SOURCE);
    const host = hostWith(bridge);
    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );

    const iframe = await screen.findByTitle("Artifact page");
    const [mountId] = bridge.registered;
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: originFor(IOS_POLICY_SOURCE, { artifactId: "myart", mountId }),
        artifactId: "myart",
        mountId: mountId,
        treePath: "",
        path: "index.html",
      }),
    );
    expect(iframe.getAttribute("src")?.startsWith("traycer-artifact://")).toBe(
      true,
    );

    // The served document's own CSP (not the loader's) is built from the
    // SAME policy source the bridge reported - not desktop's "traycer-sandbox:".
    const lastServerOptions = artifactServerCalls.at(-1);
    expect(lastServerOptions?.document.policySource).toBe(IOS_POLICY_SOURCE);
    expect(lastServerOptions?.document.csp).toBe(
      artifactContentPolicy(IOS_POLICY_SOURCE),
    );
    expect(lastServerOptions?.document.csp).toContain("traycer-artifact:");

    // Artifact serving gets its own native scheme on iOS, but the sandbox
    // LOADER itself never moves off the bundled `/sandbox/` path - mobile has
    // no privileged scheme of its own for the loader the way desktop's
    // `traycer-sandbox://` does.
    expect(sandboxLoaderBaseUrl(host)).toBe(
      new URL("/sandbox/index.html", window.location.href).href,
    );
    expect(sandboxLoaderBaseUrl(host)).not.toContain("traycer-sandbox://");
  });
});

describe("<SandboxFrame /> artifact source, served over Android's reserved https origin", () => {
  it("addresses the iframe by the https(-only) origin and adds no extra CSP source, with the loader still bundled", async () => {
    const bridge = createFakeBridge(ANDROID_POLICY_SOURCE);
    const host = hostWith(bridge);
    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge: null,
        })}
      </RunnerHostContext.Provider>,
    );

    const iframe = await screen.findByTitle("Artifact page");
    const [mountId] = bridge.registered;
    const expectedOrigin = originFor(ANDROID_POLICY_SOURCE, {
      artifactId: "myart",
      mountId,
    });
    expect(expectedOrigin).toBe(
      `https://artifact-myart--${mountId}.traycer-artifact.invalid`,
    );
    expect(iframe.getAttribute("src")).toBe(
      buildArtifactAddress({
        origin: expectedOrigin,
        artifactId: "myart",
        mountId: mountId,
        treePath: "",
        path: "index.html",
      }),
    );
    expect(iframe.getAttribute("src")?.startsWith("https://")).toBe(true);

    // No policy source to add: Android's own origin is already https, which
    // the base https-only page policy already covers.
    const lastServerOptions = artifactServerCalls.at(-1);
    expect(lastServerOptions?.document.policySource).toBeNull();
    expect(lastServerOptions?.document.csp).toBe(artifactContentPolicy(null));

    expect(sandboxLoaderBaseUrl(host)).toBe(
      new URL("/sandbox/index.html", window.location.href).href,
    );
    expect(sandboxLoaderBaseUrl(host)).not.toContain("traycer-sandbox://");
  });
});

describe("<SandboxFrame /> artifact source, with no artifact-serving capability", () => {
  it("shows the desktop-only placeholder and never creates a bridge when there is no runner host at all", () => {
    const onBridge = vi.fn<(bridge: SandboxBridgeHost | null) => void>();
    render(
      artifactFrame({
        source: artifactSource("myart", "", "index.html"),
        title: "Artifact page",
        onBridge,
      }),
    );

    expect(
      screen.getByText("This artifact opens in the desktop app."),
    ).toBeTruthy();
    expect(screen.queryByTitle("Artifact page")).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
    expect(onBridge).not.toHaveBeenCalled();
  });

  it("shows the same placeholder when the runner host exists but cannot serve artifacts", () => {
    const onBridge = vi.fn<(bridge: SandboxBridgeHost | null) => void>();
    const onStatus = vi.fn<SandboxFrameProps["onStatus"]>();
    const host = hostWith(null);
    render(
      <RunnerHostContext.Provider value={host}>
        {artifactFrame({
          source: artifactSource("myart", "", "index.html"),
          title: "Artifact page",
          onBridge,
          onStatus,
        })}
      </RunnerHostContext.Provider>,
    );

    expect(
      screen.getByText("This artifact opens in the desktop app."),
    ).toBeTruthy();
    expect(document.querySelector("iframe")).toBeNull();
    expect(onBridge).not.toHaveBeenCalled();
    expect(onStatus).toHaveBeenCalledWith("unsupported");
  });
});

describe("<SandboxFrame /> artifact page links, when the same frame moves to another page", () => {
  const NONCE = "00000000-0000-4000-8000-000000000001";

  it("aborts the old page's link signal as the same iframe is pointed at the replacement, before any load or ready", async () => {
    // The frame arms its bridge with a fresh nonce; fixing it lets the test
    // speak as the proven page.
    const randomUUID = vi.spyOn(crypto, "randomUUID").mockReturnValue(NONCE);
    try {
      const host = hostWith(desktopFakeBridge());
      const onBridge = vi.fn<(bridge: SandboxBridgeHost | null) => void>();
      const onArtifactLink =
        vi.fn<
          (link: SandboxArtifactLink, documentSignal: AbortSignal) => void
        >();
      const source = artifactSource("myart", "", "index.html");
      const pages = (path: string) => (
        <RunnerHostContext.Provider value={host}>
          {artifactFrame({
            source,
            title: "Artifact page",
            onBridge,
            onArtifactLink,
            pageNavigation: {
              path,
              visit: 0,
              onNavigate: () => undefined,
              onPageMissing: () => undefined,
              onPageUnreachable: () => undefined,
            },
          })}
        </RunnerHostContext.Provider>
      );
      const view = render(pages("index.html"));
      await vi.waitFor(() =>
        expect(onBridge.mock.calls.at(-1)?.[0]).toBeTruthy(),
      );
      const hosted = onBridge.mock.calls.at(-1)?.[0];
      const iframe = document.querySelector("iframe");
      if (hosted === null || hosted === undefined || iframe === null) {
        throw new Error("the frame never hosted a bridge");
      }
      const firstSrc = iframe.getAttribute("src");
      if (firstSrc === null) throw new Error("the frame has no address");

      // The first page proves itself and reports a link.
      hosted.receive({
        jsonrpc: "2.0",
        method: "traycer/notifications/document-ready",
        params: { nonce: NONCE, height: 120 },
      });
      hosted.receive({
        jsonrpc: "2.0",
        method: "traycer/notifications/artifact-link",
        params: { nonce: NONCE, href: "second.html", page: firstSrc },
      });
      expect(onArtifactLink).toHaveBeenCalledTimes(1);
      const documentSignal = onArtifactLink.mock.calls[0][1];
      expect(documentSignal.aborted).toBe(false);
      const generation = hosted.servedDocumentGeneration();

      view.rerender(pages("second.html"));

      // The same iframe now points at the replacement, and the old page's
      // signal is already ended: no load or ready of the new page has
      // reached the bridge, so only the move itself can have ended it.
      expect(document.querySelector("iframe")).toBe(iframe);
      const nextSrc = iframe.getAttribute("src");
      expect(nextSrc).not.toBe(firstSrc);
      expect(nextSrc).toMatch(/\/second\.html$/u);
      expect(documentSignal.aborted).toBe(true);
      expect(hosted.servedDocumentGeneration()).toBe(generation);
    } finally {
      randomUUID.mockRestore();
    }
  });
});

describe("<SandboxFrame /> artifact source, served by a worker on the pages site", () => {
  const SITE = "https://artifact-myart-0123456789abcdef.pages.test";
  const TITLE = "Artifact page";
  let now = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    setArtifactPages("https://*.pages.test");
    now = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
  });
  afterEach(() => {
    cleanup();
    setArtifactPages(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function workerBridge(origin: string, register: () => Promise<void>) {
    let interrupted: (event: { readonly mountId: string }) => void = () =>
      undefined;
    let request: (request: SandboxArtifactRequest) => void = () => undefined;
    const base = createFakeBridge(null);
    const bridge: FakeBridge = {
      ...base,
      artifactOrigin: () => origin,
      register: (mountId) => {
        base.registered.push(mountId);
        return register();
      },
      onRequest: (handler) => {
        request = handler;
        return { dispose: () => undefined };
      },
      workerServing: {
        onInterrupted: (handler) => {
          interrupted = handler;
          return { dispose: () => undefined };
        },
      },
    };
    return {
      bridge,
      interrupt: () =>
        act(() => {
          interrupted({ mountId: base.registered[0] });
        }),
      read: () =>
        act(() => {
          request({
            requestId: "read-1",
            mountId: base.registered[0],
            path: "index.html",
            offset: 0,
            length: 4,
          });
        }),
    };
  }

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  async function renderServed(
    bridge: SandboxArtifactBridge,
    source: SandboxSource,
    onStatus: SandboxFrameProps["onStatus"],
  ) {
    const view = render(
      <RunnerHostContext.Provider value={hostWith(bridge)}>
        {artifactFrame({ source, title: TITLE, onBridge: null, onStatus })}
      </RunnerHostContext.Provider>,
    );
    await advance(0);
    return view;
  }

  const frame = (): HTMLIFrameElement =>
    screen.getByTitle<HTMLIFrameElement>(TITLE);

  /** A message of the page in `from`, which is a served page's own origin. */
  function fromPage(from: Window | null, origin: string, method: string): void {
    const nonce = artifactServerCalls.at(-1)?.document.nonce;
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: from,
          origin,
          data: {
            jsonrpc: "2.0",
            method: `traycer/notifications/${method}`,
            params: { nonce, height: 100, url: frame().src },
          },
        }),
      );
    });
  }

  const page = () => artifactSource("myart", "", "index.html");
  const noStatus: SandboxFrameProps["onStatus"] = () => undefined;

  it("gives the page its own origin and throw-away cookies", async () => {
    await renderServed(
      workerBridge(SITE, () => Promise.resolve()).bridge,
      page(),
      noStatus,
    );

    expect(frame().getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-same-origin",
    );
    expect(frame().hasAttribute("credentialless")).toBe(true);
  });

  it.each([
    ["the desktop", DESKTOP_POLICY_SOURCE],
    ["an iPhone", IOS_POLICY_SOURCE],
    ["an Android phone", ANDROID_POLICY_SOURCE],
  ])("keeps the frame opaque on %s", async (_shell, policySource) => {
    await renderServed(createFakeBridge(policySource), page(), noStatus);

    expect(frame().getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame().hasAttribute("credentialless")).toBe(false);
  });

  it("keeps a page that is not an artifact's opaque, worker or not", async () => {
    await renderServed(
      workerBridge(SITE, () => Promise.resolve()).bridge,
      { kind: "html", html: "<p>app</p>" },
      noStatus,
    );

    expect(frame().getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame().hasAttribute("credentialless")).toBe(false);
  });

  it.each([
    ["an https address off the pages site", "https://artifact-myart.evil.test"],
    [
      "another artifact's address",
      "https://artifact-other-0123456789abcdef.pages.test",
    ],
  ])("never renders %s", async (_what, origin) => {
    const onStatus = vi.fn<SandboxFrameProps["onStatus"]>();

    await renderServed(
      workerBridge(origin, () => Promise.resolve()).bridge,
      page(),
      onStatus,
    );

    expect(document.querySelector("iframe")).toBeNull();
    expect(onStatus).toHaveBeenCalledWith("crashed");
  });

  it("never renders an artifact address on the app's own origin", async () => {
    vi.stubGlobal("location", { ...window.location, origin: SITE });
    const onStatus = vi.fn<SandboxFrameProps["onStatus"]>();

    await renderServed(
      workerBridge(SITE, () => Promise.resolve()).bridge,
      page(),
      onStatus,
    );

    expect(document.querySelector("iframe")).toBeNull();
    expect(onStatus).toHaveBeenCalledWith("crashed");
  });

  it("says a browser with no workers can't open it, and reports nothing to retry", async () => {
    const onStatus = vi.fn<SandboxFrameProps["onStatus"]>();

    await renderServed(
      workerBridge(SITE, () =>
        Promise.reject(new ArtifactPagesUnsupportedError()),
      ).bridge,
      page(),
      onStatus,
    );

    expect(
      screen.getByText(
        "This browser can't open this artifact. Open it in the desktop app.",
      ),
    ).toBeTruthy();
    expect(document.querySelector("iframe")).toBeNull();
    expect(onStatus).toHaveBeenCalledWith("unsupported");
    expect(onStatus).not.toHaveBeenCalledWith("crashed");
  });

  it("loads a page that lost its worker while loading again, in a new frame on the same page", async () => {
    const worker = workerBridge(SITE, () => Promise.resolve());
    await renderServed(worker.bridge, page(), noStatus);
    const first = frame();

    worker.interrupt();

    expect(frame()).not.toBe(first);
    expect(frame().getAttribute("src")).toBe(first.getAttribute("src"));
    expect(worker.bridge.registered).toHaveLength(1);
  });

  it("leaves a page alone that had long finished", async () => {
    const worker = workerBridge(SITE, () => Promise.resolve());
    await renderServed(worker.bridge, page(), noStatus);
    const first = frame();
    fromPage(first.contentWindow, SITE, "document-ready");
    now += 1_001;

    worker.interrupt();

    expect(frame()).toBe(first);
  });

  it("does not take a read still running for silence", async () => {
    const worker = workerBridge(SITE, () => Promise.resolve());
    const source = page();
    await renderServed(
      worker.bridge,
      {
        ...source,
        manifest: {
          files: {
            "index.html": {
              sha256: "sha-stub",
              byteLength: 4,
              mediaType: "text/html",
              status: "published",
            },
          },
        },
        readSpan: () => new Promise(() => undefined),
      },
      noStatus,
    );
    worker.interrupt();
    const second = frame();
    worker.read();

    await advance(6_000);

    expect(frame()).toBe(second);
  });

  it("stops looking once the new page says it started, and loads it again if the worker is lost again", async () => {
    const worker = workerBridge(SITE, () => Promise.resolve());
    await renderServed(worker.bridge, page(), noStatus);
    worker.interrupt();
    const second = frame();
    fromPage(second.contentWindow, SITE, "document-started");

    await advance(4_000);
    expect(frame()).toBe(second);
    worker.interrupt();

    expect(frame()).not.toBe(second);
  });

  it("hears nothing from the old frame's window, or from another origin", async () => {
    const worker = workerBridge(SITE, () => Promise.resolve());
    await renderServed(worker.bridge, page(), noStatus);
    const old = frame().contentWindow;
    worker.interrupt();
    const second = frame();

    fromPage(old, SITE, "document-started");
    fromPage(old, SITE, "document-ready");
    fromPage(second.contentWindow, "https://other.test", "document-started");
    await advance(2_000);

    // Still silent, so it is loaded once more.
    expect(frame()).not.toBe(second);
  });

  it("loads a silent page three times and no more", async () => {
    const worker = workerBridge(SITE, () => Promise.resolve());
    await renderServed(worker.bridge, page(), noStatus);
    const initial = frame();
    worker.interrupt();
    const first = frame();
    expect(first).not.toBe(initial);
    await advance(2_000);
    const second = frame();
    expect(second).not.toBe(first);
    await advance(2_000);
    const third = frame();
    expect(third).not.toBe(second);

    await advance(4_000);
    worker.interrupt();

    expect(frame()).toBe(third);
  });
});
