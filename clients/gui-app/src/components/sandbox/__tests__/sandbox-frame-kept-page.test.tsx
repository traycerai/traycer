import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  SandboxFrame,
  type SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import type { SandboxStatus } from "@/lib/sandbox/bridge-host";
import type { ArtifactServerOptions } from "@/lib/sandbox/artifact-serving";
import { RunnerHostContext } from "@/providers/runner-host-context";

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

const TITLE = "Board";
/** How long the replaced page may stay. */
const LIMIT_MS = 5_000;
/** When a page, or its mount, that never comes counts as crashed. */
const LOAD_MS = 15_000;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  servers.length = 0;
  vi.useRealTimers();
});

type Register = () => Promise<void>;

function runnerHost(register: Register): IRunnerHost {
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
    sandboxArtifacts: {
      policySource: "traycer-sandbox:",
      artifactOrigin: ({ artifactId }: { readonly artifactId: string }) =>
        `traycer-sandbox://artifact-${artifactId}`,
      register,
      unregister: () => Promise.resolve(),
      onRequest: () => ({ dispose: () => undefined }),
      onCancel: () => ({ dispose: () => undefined }),
      respond: () => Promise.resolve(),
    },
  });
}

const readSpan = () => Promise.resolve({ unavailable: "missing" } as const);
const resolveOutsideReference = () => null;
function version(sha256: string): SandboxSource {
  return {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas",
    treePath: "",
    entryPath: "index.html",
    manifest: {
      files: {
        "index.html": {
          sha256,
          byteLength: 0,
          mediaType: "text/html",
          status: "published",
        },
      },
    },
    readSpan,
    resolveOutsideReference,
  };
}

async function mount(keeps: boolean) {
  const register = vi.fn<Register>(() => Promise.resolve());
  const host = runnerHost(register);
  const onStatus = vi.fn<(status: SandboxStatus) => void>();
  const onShown = vi.fn<(shown: boolean) => void>();
  const ref = vi.fn<(node: HTMLIFrameElement | null) => void>();
  const tree = (sha256: string, remountKey: string) => (
    <RunnerHostContext.Provider value={host}>
      <SandboxFrame
        source={version(sha256)}
        kind="page"
        title={TITLE}
        appName={null}
        networkPolicy="https-only"
        appCsp={null}
        permissions={[]}
        appRequests={null}
        className=""
        height={null}
        onSize={() => undefined}
        onStatus={onStatus}
        onRequestTeardown={() => undefined}
        displayMode="inline"
        pageNavigation={null}
        onBridge={null}
        remountKey={remountKey}
        {...(keeps ? { keepsPageFor: () => true, onShown } : {})}
        ref={ref}
      />
    </RunnerHostContext.Provider>
  );
  const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
  const view = render(tree("v1", "0"));
  await settle();
  const frames = () =>
    Array.from(view.container.querySelectorAll<HTMLIFrameElement>("iframe"));
  const newest = (): HTMLIFrameElement => {
    const frame = frames().at(-1);
    if (frame === undefined) throw new Error("no page is loading");
    return frame;
  };
  /** The newest page finishes loading and answers for itself. */
  const ready = async () => {
    const data = {
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: servers.at(-1)?.document.nonce, height: 100 },
    };
    const source = newest().contentWindow;
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data, source }));
    });
    await settle();
  };
  return {
    register,
    onStatus,
    onShown,
    ref,
    frames,
    newest,
    ready,
    wait: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)),
    replace: async (sha256: string, remountKey: string) => {
      view.rerender(tree(sha256, remountKey));
      await settle();
    },
  };
}

const isHidden = (frame: HTMLIFrameElement): boolean =>
  frame.classList.contains("opacity-0");

describe("<SandboxFrame /> keeping the page on screen while the next one loads", () => {
  async function replaced() {
    const page = await mount(true);
    await page.ready();
    const first = page.newest();
    await page.replace("v2", "0");
    return { page, first };
  }

  it("keeps the very same page, without input, until the next one is ready", async () => {
    const { page, first } = await replaced();
    const next = page.newest();
    expect(page.frames()).toEqual([first, next]);
    expect(first.hasAttribute("inert")).toBe(true);
    expect(first.getAttribute("aria-hidden")).toBe("true");
    expect(isHidden(first)).toBe(false);
    expect(isHidden(next)).toBe(true);
    expect(page.onShown.mock.lastCall).toEqual([false]);

    await page.ready();
    expect(page.frames()).toEqual([next]);
    expect(isHidden(next)).toBe(false);
    expect(page.onShown.mock.lastCall).toEqual([true]);
  });

  it("names the next page's frame, also after the kept one went", async () => {
    const { page } = await replaced();
    await page.ready();
    expect(page.ref.mock.lastCall).toEqual([page.newest()]);
  });

  it("shows the next page as far as it is once the limit ran out", async () => {
    const { page, first } = await replaced();
    await page.wait(LIMIT_MS - 1);
    expect(page.frames()).toContain(first);
    await page.wait(1);
    expect(page.frames()).toEqual([page.newest()]);
    expect(page.frames()).not.toContain(first);
    expect(isHidden(page.newest())).toBe(false);
    expect(page.onShown.mock.lastCall).toEqual([true]);
    expect(page.onStatus).not.toHaveBeenCalledWith("crashed");
  });

  it("replaces only the loading page when another version comes, within the first one's limit", async () => {
    const { page, first } = await replaced();
    const second = page.newest();
    await page.wait(LIMIT_MS - 1_000);
    await page.replace("v3", "0");
    expect(page.frames()).toEqual([first, page.newest()]);
    expect(page.newest()).not.toBe(second);

    await page.wait(1_000);
    expect(page.frames()).not.toContain(first);
  });

  it("goes when the next page cannot be mounted", async () => {
    const page = await mount(true);
    await page.ready();
    page.register.mockRejectedValueOnce(new Error("no mount"));
    await page.replace("v2", "0");
    expect(page.frames()).toEqual([]);
    expect(page.onStatus).toHaveBeenCalledWith("crashed");
    expect(page.onShown.mock.lastCall).toEqual([true]);
  });

  it("reports a mount that never becomes ready, and still shows its page when it does", async () => {
    const page = await mount(true);
    await page.ready();
    const mounted = Promise.withResolvers<void>();
    page.register.mockReturnValueOnce(mounted.promise);
    await page.replace("v2", "0");
    await page.wait(LIMIT_MS);
    expect(page.frames()).toEqual([]);
    await page.wait(LOAD_MS - LIMIT_MS - 1);
    expect(page.onStatus).not.toHaveBeenCalledWith("crashed");
    await page.wait(1);
    expect(page.onStatus).toHaveBeenCalledWith("crashed");

    mounted.resolve();
    await page.wait(0);
    await page.ready();
    expect(isHidden(page.newest())).toBe(false);
    expect(page.onStatus.mock.lastCall).toEqual(["ready"]);
  });

  it("does not keep a page that crashed after it was ready", async () => {
    const page = await mount(true);
    await page.ready();
    // It never answers the ping that follows its ready.
    await page.wait(LIMIT_MS);
    expect(page.onStatus.mock.lastCall).toEqual(["crashed"]);
    await page.replace("v2", "0");
    expect(page.frames()).toEqual([page.newest()]);
  });

  it("does not keep a page that is asked to mount afresh", async () => {
    const page = await mount(true);
    await page.ready();
    const first = page.newest();
    await page.replace("v1", "1");
    expect(page.frames()).not.toContain(first);
  });

  it("keeps nothing for a caller that does not ask for it", async () => {
    const page = await mount(false);
    await page.ready();
    const first = page.newest();
    await page.replace("v2", "0");
    expect(page.frames()).toEqual([page.newest()]);
    expect(page.newest()).not.toBe(first);
    expect(isHidden(page.newest())).toBe(false);
  });
});
