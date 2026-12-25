import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOSTED_TILE_INSTANCE_ID_ATTRIBUTE } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { hasTileSurfaceLiveFrame } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  SandboxFrame,
  type SandboxFrameProps,
} from "@/components/sandbox/sandbox-frame";
import type { SandboxStatus } from "@/lib/sandbox/bridge-host";

const { openLink } = vi.hoisted(() => ({ openLink: vi.fn() }));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

afterEach(() => {
  cleanup();
  openLink.mockReset();
});

function frameWindow(): Window {
  const iframe = document.querySelector("iframe");
  const win = iframe?.contentWindow ?? null;
  if (win === null) throw new Error("no frame window");
  return win;
}

/** A message as the frame's own window posts it. */
function fromFrame(data: unknown): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data, source: frameWindow() }),
    );
  });
}

function frame(html: string, onStatus: (status: SandboxStatus) => void) {
  return (
    <SandboxFrame
      source={{ kind: "html", html }}
      kind="page"
      title="Page"
      appName={null}
      networkPolicy="open"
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
      ref={null}
    />
  );
}

const PROXY_READY = {
  jsonrpc: "2.0",
  method: "ui/notifications/sandbox-proxy-ready",
  params: {},
};

describe("<SandboxFrame /> link confirm", () => {
  it("takes the confirm down when the bridge is disposed under it", () => {
    const statuses: SandboxStatus[] = [];
    render(
      <SandboxFrame
        source={{ kind: "html", html: "<p>page</p>" }}
        kind="page"
        title="Page"
        appName={null}
        networkPolicy="open"
        appCsp={null}
        permissions={[]}
        appRequests={null}
        className=""
        height={null}
        onSize={() => undefined}
        onStatus={(status) => statuses.push(status)}
        onRequestTeardown={() => undefined}
        displayMode="inline"
        pageNavigation={null}
        onBridge={null}
        ref={null}
      />,
    );
    fromFrame(PROXY_READY);
    fromFrame({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/open-link",
      params: { url: "https://example.com/a" },
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "https://example.com/a",
    );

    // The loader coming back disposes the bridge; the frame stays mounted.
    fromFrame(PROXY_READY);
    expect(statuses).toContain("disposed");
    expect(statuses).toContain("crashed");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openLink).not.toHaveBeenCalled();
  });
});

describe("<SandboxFrame /> unexpected disposal", () => {
  it("reports crashed when the loader comes back while mounted", () => {
    const statuses: SandboxStatus[] = [];
    render(frame("<p>page</p>", (status) => statuses.push(status)));
    fromFrame(PROXY_READY);
    expect(statuses).not.toContain("crashed");

    fromFrame(PROXY_READY);
    expect(statuses).toContain("crashed");
  });

  it("does not report crashed when new content replaces the frame", () => {
    const statuses: SandboxStatus[] = [];
    const onStatus = (status: SandboxStatus): void => {
      statuses.push(status);
    };
    const { rerender } = render(frame("<p>one</p>", onStatus));
    fromFrame(PROXY_READY);

    rerender(frame("<p>two</p>", onStatus));
    expect(statuses).not.toContain("crashed");
  });

  it("does not report crashed when the frame unmounts", () => {
    const statuses: SandboxStatus[] = [];
    const { unmount } = render(
      frame("<p>page</p>", (status) => statuses.push(status)),
    );
    fromFrame(PROXY_READY);

    unmount();
    expect(statuses).not.toContain("crashed");
  });
});

describe("<SandboxFrame /> allow attribute", () => {
  function frame(
    kind: "page" | "app",
    permissions: SandboxFrameProps["permissions"],
  ) {
    return (
      <SandboxFrame
        source={{ kind: "html", html: "<p>page</p>" }}
        kind={kind}
        title="Page"
        appName={null}
        networkPolicy="open"
        appCsp={null}
        permissions={permissions}
        appRequests={null}
        className=""
        height={null}
        onSize={() => undefined}
        onStatus={() => undefined}
        onRequestTeardown={() => undefined}
        displayMode="inline"
        pageNavigation={null}
        onBridge={null}
        ref={null}
      />
    );
  }

  it("delegates an MCP App exactly its declared permissions", () => {
    render(frame("app", ["camera", "clipboard-write"]));
    expect(screen.getByTitle("Page").getAttribute("allow")).toBe(
      "camera *; clipboard-write *",
    );
  });

  it("delegates nothing to a loader page", () => {
    render(frame("page", []));
    expect(screen.getByTitle("Page").getAttribute("allow")).toBe("");
  });
});

describe("<SandboxFrame /> in a hosted chat", () => {
  it("is a live frame of that chat, as is the one that replaces it, until it unmounts", () => {
    const chat = (page: ReactNode) => (
      <div {...{ [HOSTED_TILE_INSTANCE_ID_ATTRIBUTE]: "chat-1" }}>{page}</div>
    );
    const page = (html: string) => chat(frame(html, () => undefined));
    const { rerender } = render(page("<p>one</p>"));
    expect(hasTileSurfaceLiveFrame("chat-1")).toBe(true);
    rerender(page("<p>two</p>"));
    expect(hasTileSurfaceLiveFrame("chat-1")).toBe(true);
    rerender(chat(null));
    expect(hasTileSurfaceLiveFrame("chat-1")).toBe(false);
  });
});
