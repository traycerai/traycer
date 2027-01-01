import { testPendingPairs } from "@/components/sandbox/__tests__/pending-page-pairs";
import { Profiler } from "react";
import { appLogger } from "@/lib/logger";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { createStore, useStore } from "zustand";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  advance,
  flush,
  installServedPageHooks,
  onScreen,
  pageIn,
  latestServer,
  runnerHost,
  type ServedPage,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createHostObjectReader,
  type ArtifactObjectRequest,
} from "@/lib/sandbox/artifact-serving/host-object-reader";
import { fenceArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import { JSDOM, VirtualConsole } from "jsdom";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { ArtifactPagesFrame } from "../artifact-pages-frame";
import { useServedManifest } from "@/hooks/epic/use-index-served-head";

interface Connection {
  readonly hostTransportStatus: StreamConnectionStatus;
}
const task = createStore<Connection>(() => ({ hostTransportStatus: "open" }));

vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStoreWhen: <T,>(
    selector: (state: Connection) => T,
    fallback: T,
    enabled: boolean,
  ) => useStore(task, enabled ? selector : () => fallback),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

installServedPageHooks();
const bytes = {
  kind: "bytes",
  bytesBase64: btoa("<p>abc</p>"),
  totalBytes: 10,
  offset: 0,
  mediaType: "text/html",
} as const;
const request = vi.fn<ArtifactObjectRequest>();
const status = vi.fn();
const onBridge = vi.fn<(bridge: SandboxBridgeHost | null) => void>();
const readSpan = createHostObjectReader({ request, epicId: "task" });
beforeEach(() => {
  task.setState({ hostTransportStatus: "open" });
  status.mockClear();
  onBridge.mockClear();
  request.mockReset().mockResolvedValue(bytes);
});
const host = runnerHost();
const entry = {
  sha256: "sha-page",
  mediaType: "text/html",
  byteLength: 10,
  status: "published",
} as const;
const outside = () => null;
function Report({
  sha256,
  published,
  sibling,
  reader,
}: {
  readonly sha256: string | null;
  readonly published: boolean;
  readonly sibling?: string;
  readonly reader?: typeof readSpan;
}) {
  const manifest = useServedManifest({
    capturedAt: 1,
    files: {
      ...(sha256 === null
        ? {}
        : {
            "index.html": {
              ...entry,
              sha256,
              status: published ? ("published" as const) : ("unknown" as const),
            },
          }),
      "details.html": { ...entry, sha256: sibling ?? "sha-details" },
      "style.css": { ...entry, sha256: "sha-style", mediaType: "text/css" },
    },
  });
  if (!manifest) throw new Error("No manifest");

  return (
    <RunnerHostContext value={host}>
      <ArtifactPagesFrame
        commenting={false}
        onCommentPage={null}
        onStatus={status}
        onBridge={onBridge}
        onTextSelection={null}
        onFrame={null}
        overlay={null}
        sourceEquivalent={undefined}
        title="Report"
        source={{
          kind: "artifact",
          artifactId: "report",
          treePath: "site",
          entryPath: "index.html",
          readSpan: reader ?? readSpan,
          manifest,
          resolveOutsideReference: outside,
        }}
      />
    </RunnerHostContext>
  );
}

const documentFrame = <Report sha256={entry.sha256} published />;

function tab(selected: boolean) {
  return (
    <TabBodySelectedContext value={selected}>
      {documentFrame}
    </TabBodySelectedContext>
  );
}

function waiting(page: ServedPage, url: string) {
  page.load();
  page.notify("traycer/notifications/document-ready", {
    url,
    waiting: true,
    height: 0,
  });
}

const failureNotice = "Couldn't load this page from its host.";

function rpcError(
  code: "FORBIDDEN" | "E_HOST_UNSUPPORTED" | "RPC_ERROR",
  refusedConnection: boolean,
) {
  return new HostRpcError({
    code,
    message: "Read failed",
    requestId: "request",
    method: "epic.readArtifactObject",
    fatalDetails: refusedConnection
      ? {
          code: "FORBIDDEN",
          reason: "Busy",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        }
      : null,
  });
}

function retry() {
  return screen.queryByRole("button", { name: "Retry" });
}

function serve(path: string) {
  return latestServer().serve({
    path: "site/" + path,
    offset: 0,
    length: 1024 * 1024,
    signal: new AbortController().signal,
  });
}

testPendingPairs(host, "Report", bytes, (sha256, sibling, reader) => (
  <Report sha256={sha256} sibling={sibling} reader={reader} published />
));

it("opens once from the prepared bytes after two 500 answers, without showing a failure", async () => {
  request
    .mockRejectedValueOnce(rpcError("RPC_ERROR", false))
    .mockRejectedValueOnce(rpcError("RPC_ERROR", false));
  render(tab(true));
  await flush();
  const server = latestServer();
  await advance(999);
  expect(screen.queryByText("Loading…")).toBeNull();
  expect(screen.queryByText(failureNotice)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(retry()).toBeNull();
  await advance(1999);
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByTitle("Report")).toBeNull();
  expect(screen.queryByText(failureNotice)).toBeNull();
  await advance(1);
  expect(latestServer()).toBe(server);
  const frame = onScreen("Report");
  const reply = await serve("index.html");
  if (reply.kind !== "bytes") throw new Error("no document");
  expect(new TextDecoder().decode(reply.bytes)).toContain("<p>abc</p>");
  await pageIn(frame).serve();
  await advance(60_000);
  expect(request).toHaveBeenCalledTimes(3);
  expect(onScreen("Report")).toBe(frame);
  expect(screen.queryByText("Loading…")).toBeNull();
});

it.each(["denied", "old host", "published missing"] as const)(
  "stops at once for %s",
  async (cause) => {
    if (cause === "published missing")
      request.mockResolvedValue({ kind: "unavailable", reason: "missing" });
    else
      request.mockRejectedValue(
        rpcError(
          cause === "denied" ? "FORBIDDEN" : "E_HOST_UNSUPPORTED",
          false,
        ),
      );
    render(tab(true));
    await flush();
    expect(screen.getByText(failureNotice)).toBeTruthy();
    expect(retry()).toBeTruthy();
    await advance(60_000);
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it.each([
  "failed",
  "not-downloaded",
  "connection refusal",
  "transport",
] as const)("asks again after %s", async (cause) => {
  if (cause === "connection refusal")
    request.mockRejectedValueOnce(rpcError("FORBIDDEN", true));
  else if (cause === "transport")
    request.mockRejectedValueOnce(new Error("Disconnected"));
  else request.mockResolvedValueOnce({ kind: "unavailable", reason: cause });
  render(tab(true));
  await flush();
  expect(retry()).toBeNull();
  await advance(1000);
  expect(onScreen("Report").src).toContain("index.html");
  expect(request).toHaveBeenCalledTimes(2);
});

it("keeps a failed read visible from 15 seconds until arrival, including during retries", async () => {
  request.mockResolvedValue({ kind: "unavailable", reason: "failed" });
  render(tab(true));
  await flush();
  for (const [index, delay] of [1000, 2000, 4000, 8000].entries()) {
    await advance(delay - 1);
    expect(request).toHaveBeenCalledTimes(index + 1);
    expect(retry()).toBeNull();
    await advance(1);
  }
  const notice = screen.getByText(failureNotice);
  const last = Promise.withResolvers<EpicReadArtifactObjectResponse>();
  request.mockReturnValueOnce(last.promise);
  await advance(14999);
  expect(request).toHaveBeenCalledTimes(5);
  await advance(1);
  expect(request).toHaveBeenCalledTimes(6);
  await advance(30_000);
  expect(screen.getByText(failureNotice)).toBe(notice);
  last.resolve(bytes);
  await flush();
  expect(onScreen("Report")).toBeTruthy();
  expect(retry()).toBeNull();
});

it("offers Retry on a slow read after 15 connected seconds, and restarts twice", async () => {
  request.mockImplementation(() => new Promise(() => undefined));
  render(tab(true));
  await flush();
  for (let count = 0; count < 3; count++) {
    await advance(5000);
    act(() => task.setState({ hostTransportStatus: "reconnecting" }));
    await advance(40_000);
    act(() => task.setState({ hostTransportStatus: "open" }));
    await advance(9999);
    expect(retry()).toBeNull();
    await advance(1);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText(failureNotice)).toBeNull();
    expect(screen.queryByTitle("Report")).toBeNull();
    const button = screen.getByRole("button", { name: "Retry" });
    if (count === 2) break;
    fireEvent.click(button);
    await flush();
    expect(request.mock.calls[count][2].aborted).toBe(true);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(retry()).toBeNull();
  }
});

it("defers a due read until the tab is selected and connected and releases a hidden server", async () => {
  request
    .mockResolvedValueOnce({ kind: "unavailable", reason: "failed" })
    .mockImplementationOnce(() => new Promise(() => undefined));
  const view = render(tab(false));
  await advance(3000);
  expect(request).not.toHaveBeenCalled();
  view.rerender(tab(true));
  await flush();
  const server = latestServer();
  view.rerender(tab(false));
  await advance(5000);
  expect(request).toHaveBeenCalledTimes(1);
  act(() => task.setState({ hostTransportStatus: "reconnecting" }));
  view.rerender(tab(true));
  await advance(2000);
  expect(request).toHaveBeenCalledTimes(1);
  act(() => task.setState({ hostTransportStatus: "open" }));
  await flush();
  expect(request).toHaveBeenCalledTimes(2);
  expect(latestServer()).toBe(server);
  view.rerender(tab(false));
  await advance(15_000);
  expect(request.mock.calls[1][2].aborted).toBe(true);
  expect(screen.getByText(failureNotice)).toBeTruthy();
  view.rerender(tab(true));
  await flush();
  expect(onScreen("Report")).toBeTruthy();
  expect(latestServer()).not.toBe(server);
});

it("keeps the served mount when bytes and hidden release land in the same render", async () => {
  const shell = host.sandboxArtifacts;
  if (!shell) throw new Error("missing serving bridge");
  const register = vi.spyOn(shell, "register");
  const unregister = vi.spyOn(shell, "unregister");
  const read = Promise.withResolvers<EpicReadArtifactObjectResponse>();
  request.mockReturnValueOnce(read.promise);
  try {
    const view = render(tab(true));
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    view.rerender(tab(false));
    await advance(14999);
    await act(async () => {
      read.resolve(bytes);
      await vi.advanceTimersByTimeAsync(1);
    });
    const frame = onScreen("Report");
    expect(frame.src).toContain(`/m/${register.mock.calls[0][0]}/`);
    expect(unregister).not.toHaveBeenCalled();
    view.rerender(tab(true));
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(onScreen("Report")).toBe(frame);
    expect(unregister).not.toHaveBeenCalled();
  } finally {
    register.mockRestore();
    unregister.mockRestore();
  }
});

it("ignores an HTML fetch and starts a fresh frame only when a failed link opens", async () => {
  render(tab(true));
  await flush();
  const frame = onScreen("Report");
  const initial = pageIn(frame);
  await initial.serve();
  request.mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
  const reply = await serve("details.html");
  if (reply.kind !== "bytes") throw new Error("missing stand-in");
  expect(new TextDecoder().decode(reply.bytes)).toContain(
    '"artifactPage":"waiting"',
  );
  await advance(20_000);
  expect(onScreen("Report")).toBe(frame);
  expect(retry()).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  waiting(initial, new URL("details.html", frame.src).href);
  await flush();
  const details = onScreen("Report");
  expect(details).not.toBe(frame);
  expect(details.src).toContain("details.html");
  await pageIn(details).serve();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(details.src).toContain("index.html");
  expect(
    screen.getByRole("button", { name: "Back" }).hasAttribute("disabled"),
  ).toBe(true);
});

it.each([
  ["Back", "index.html", "edited-index"],
  ["Home", "index.html", "edited-index"],
  ["Retry", "details.html", "sha-details"],
  ["new bytes", "details.html", "edited-details"],
])(
  "keeps a linked page's refusal through a sibling edit until %s",
  async (action, path, sha256) => {
    const shell = host.sandboxArtifacts;
    if (!shell) throw new Error("missing serving bridge");
    const register = vi.spyOn(shell, "register");
    try {
      const view = render(documentFrame);
      await flush();
      const first = onScreen("Report");
      const page = pageIn(first);
      await page.serve();
      request.mockRejectedValueOnce(rpcError("FORBIDDEN", false));
      const reply = await serve("details.html");
      if (reply.kind !== "bytes") throw new Error("missing stand-in");
      expect(new TextDecoder().decode(reply.bytes)).toContain(
        '"artifactPage":"unreachable"',
      );
      page.load();
      page.notify("traycer/notifications/document-ready", {
        url: new URL("details.html", first.src).href,
        height: 0,
      });
      page.notify("traycer/notifications/page-unreachable", {});
      const notice = screen.getByText(failureNotice);
      view.rerender(<Report sha256="edited-index" published />);
      await advance(30000);
      expect(register).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledTimes(2);
      expect(screen.getByText(failureNotice)).toBe(notice);

      if (action === "new bytes")
        view.rerender(
          <Report sha256="edited-index" published sibling="edited-details" />,
        );
      else fireEvent.click(screen.getByRole("button", { name: action }));
      await flush();
      expect(request.mock.calls[2][1].sha256).toBe(sha256);
      expect(onScreen("Report").src).toContain(path);
      expect(screen.queryByText(failureNotice)).toBeNull();
    } finally {
      register.mockRestore();
    }
  },
);

it("drops a late answer after Back leaves the page being read", async () => {
  render(tab(true));
  await flush();
  const first = onScreen("Report");
  const initial = pageIn(first);
  initial.open();
  const pending = Promise.withResolvers<EpicReadArtifactObjectResponse>();
  request.mockReturnValueOnce(pending.promise);
  waiting(initial, new URL("details.html", first.src).href);
  await flush();
  expect(request.mock.calls[1][1].sha256).toBe("sha-details");
  expect(screen.queryByTitle("Report")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await flush();
  const home = onScreen("Report");
  await pageIn(home).serve();
  pending.resolve(bytes);
  await flush();
  expect(request.mock.calls[1][2].aborted).toBe(true);
  expect(onScreen("Report").src).toContain("index.html");
});

it("only retries pages that still belong to the folder", async () => {
  render(tab(true));
  await flush();
  const first = onScreen("Report");
  waiting(pageIn(first), new URL("removed.html", first.src).href);
  await advance(60_000);
  expect(screen.getByText("This page is not in the artifact.")).toBeTruthy();
  expect(onScreen("Report")).toBe(first);
});

it("retires the old retry and clock when new bytes replace the same page", async () => {
  request
    .mockResolvedValueOnce({ kind: "unavailable", reason: "failed" })
    .mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
  const view = render(documentFrame);
  await flush();
  await advance(900);
  view.rerender(<Report sha256="sha-replacement" published />);
  await flush();
  await advance(999);
  expect(screen.queryByText("Loading…")).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(request.mock.calls[2][1].sha256).toBe("sha-replacement");
  expect(onScreen("Report")).toBeTruthy();
});

it("uses the publication answer at the start of a missing read, even when the same bytes become published", async () => {
  const held = Promise.withResolvers<EpicReadArtifactObjectResponse>();
  request
    .mockReturnValueOnce(held.promise)
    .mockResolvedValue({ kind: "unavailable", reason: "missing" });
  const view = render(<Report sha256={entry.sha256} published={false} />);
  await flush();
  const server = latestServer();
  view.rerender(documentFrame);
  held.resolve({ kind: "unavailable", reason: "missing" });
  await flush();
  expect(retry()).toBeNull();
  await advance(1000);
  expect(screen.getByText(failureNotice)).toBeTruthy();
  await advance(30_000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(latestServer()).toBe(server);
});

it.each(["slow picture", "reconnect", "hung script", "stalled picture"])(
  "watches the served bootstrap through a %s",
  async (scenario) => {
    render(documentFrame);
    await flush();
    const frame = onScreen("Report");
    const page = pageIn(frame);
    const reply = await serve("index.html");
    if (reply.kind !== "bytes") throw new Error("no document");
    const html = new TextDecoder().decode(reply.bytes);
    const script = html.slice(
      html.indexOf("<script>") + 8,
      html.indexOf("</script>"),
    );
    const dom = new JSDOM('<!doctype html><img src="large.png">', {
      url: frame.src,
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole(),
    });
    try {
      const guest = dom.window;
      // Hold load as the browser does for the picture. A hung script also
      // prevents the guest's interval from getting a turn.
      guest.addEventListener(
        "load",
        (event) => event.stopImmediatePropagation(),
        { once: true },
      );
      const sent = vi.fn((message: unknown) => page.send(message));
      guest.postMessage = sent;
      guest.Date.now = Date.now;
      guest.setInterval =
        scenario === "hung script" ? () => 0 : window.setInterval;
      guest.clearInterval = window.clearInterval;
      guest.ResizeObserver = ResizeObserver;
      guest.eval(script);
      const bridge = onBridge.mock.lastCall?.[0];
      if (!bridge) throw new Error("missing page bridge");
      if (scenario === "reconnect") {
        bridge.setConnectionAway(true);
        await advance(301_000);
        expect(bridge.status).toBe("loading");
        bridge.setConnectionAway(false);
      }
      if (scenario === "hung script" || scenario === "stalled picture") {
        await advance(scenario === "hung script" ? 14_999 : 299_999);
        expect(bridge.status).toBe("loading");
        await advance(1);
        expect(bridge.status).toBe("crashed");
        expect(status).toHaveBeenCalledWith("crashed");
        if (scenario === "stalled picture") {
          const timers = vi.getTimerCount();
          sent.mockClear();
          status.mockClear();
          await advance(5000);
          expect(sent.mock.lastCall?.[0]).toMatchObject({
            method: "traycer/notifications/document-loading",
          });
          expect(bridge.status).toBe("crashed");
          expect(status).not.toHaveBeenCalled();
          expect(vi.getTimerCount()).toBe(timers);
        }
      } else {
        await advance(20_000);
        expect(bridge.status).toBe("loading");
        page.load();
        guest.dispatchEvent(new guest.Event("load"));
        expect(status).not.toHaveBeenCalledWith("crashed");
        expect(status).toHaveBeenCalledWith("ready");
      }
    } finally {
      dom.window.close();
    }
  },
);

it("waits without a read when the folder has no entry, then opens on new content", async () => {
  const view = render(<Report sha256={null} published />);
  await flush();
  await advance(1000);
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(retry()).toBeNull();
  expect(screen.queryByText(failureNotice)).toBeNull();
  expect(screen.queryByText("This page is not in the artifact.")).toBeNull();
  await advance(14000);
  expect(retry()).toBeTruthy();
  expect(screen.queryByTitle("Report")).toBeNull();
  expect(request).not.toHaveBeenCalled();
  view.rerender(documentFrame);
  await flush();
  expect(onScreen("Report").src).toContain("index.html");
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(["Retry", "16 s hidden"])(
  "replaces an unanswered registration after %s and keeps the new page when the old lease answers",
  async (cause) => {
    const shell = host.sandboxArtifacts;
    if (!shell) throw new Error("missing serving bridge");
    const retired = Promise.withResolvers<void>();
    const register = vi
      .spyOn(shell, "register")
      .mockReturnValueOnce(retired.promise);
    const unregister = vi.spyOn(shell, "unregister");
    try {
      const view = render(tab(true));
      if (cause === "16 s hidden") {
        await advance(500);
        view.rerender(tab(false));
        await advance(16000);
        expect(register).toHaveBeenCalledTimes(1);
        expect(request).not.toHaveBeenCalled();
        view.rerender(tab(true));
      } else {
        await advance(14999);
        expect(retry()).toBeNull();
        await advance(1);
        expect(screen.getByText(failureNotice)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      }
      await flush();
      expect(register).toHaveBeenCalledTimes(2);
      const frame = onScreen("Report");
      await pageIn(frame).serve();
      retired.resolve();
      await flush();
      expect(unregister.mock.calls).toEqual([[register.mock.calls[0][0]]]);
      expect(request).toHaveBeenCalledTimes(1);
      expect(onScreen("Report")).toBe(frame);
      expect(retry()).toBeNull();
    } finally {
      register.mockRestore();
      unregister.mockRestore();
    }
  },
);

it("unregisters a retired mount once when it answers during the new page's retry delay", async () => {
  const shell = host.sandboxArtifacts;
  if (!shell) throw new Error("missing serving bridge");
  const retired = Promise.withResolvers<void>();
  const register = vi
    .spyOn(shell, "register")
    .mockReturnValueOnce(retired.promise);
  const unregister = vi.spyOn(shell, "unregister");
  request.mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
  try {
    const view = render(documentFrame);
    const [oldId] = register.mock.calls[0];
    view.rerender(<Report sha256="new" published />);
    await flush();
    expect(request.mock.calls[0][1].sha256).toBe("new");
    expect(unregister).not.toHaveBeenCalled();
    await advance(500);
    retired.resolve();
    await flush();
    expect(unregister.mock.calls).toEqual([[oldId]]);
    view.rerender(<Report sha256="new" sibling="edited" published />);
    await advance(499);
    expect(request).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(request.mock.calls[1][1].sha256).toBe("new");
    expect(onScreen("Report")).toBeTruthy();
    view.unmount();
    await flush();
    expect(unregister.mock.calls.filter(([id]) => id === oldId)).toHaveLength(
      1,
    );
  } finally {
    register.mockRestore();
    unregister.mockRestore();
  }
});

it.each(["hidden release", "sibling edit"])(
  "keeps Loading and Retry through a fresh registration and a slow read after %s",
  async (change) => {
    const shell = host.sandboxArtifacts;
    if (!shell) throw new Error("missing serving bridge");
    const hidden = change === "hidden release";
    request.mockImplementation(() => new Promise(() => undefined));
    const view = render(tab(!hidden));
    await flush();
    await advance(15000);
    expect(request).toHaveBeenCalledTimes(hidden ? 0 : 1);
    const next = Promise.withResolvers<void>();
    const register = vi
      .spyOn(shell, "register")
      .mockReturnValueOnce(next.promise);
    try {
      view.rerender(
        hidden ? (
          tab(true)
        ) : (
          <TabBodySelectedContext value>
            <Report sha256={entry.sha256} published sibling="edited" />
          </TabBodySelectedContext>
        ),
      );
      expect(register).toHaveBeenCalledTimes(1);
      await advance(14999);
      expect(screen.getByText("Loading…")).toBeTruthy();
      expect(retry()).toBeTruthy();
      next.resolve();
      await flush();
      expect(request).toHaveBeenCalledTimes(hidden ? 1 : 2);
      await advance(15000);
      expect(screen.getByText("Loading…")).toBeTruthy();
      expect(retry()).toBeTruthy();
      expect(screen.queryByText(failureNotice)).toBeNull();
    } finally {
      register.mockRestore();
    }
  },
);

it("reads an edit to a delivered page once while hidden and retries on return", async () => {
  const view = render(tab(true));
  await flush();
  expect(screen.getByTitle("Report")).toBeTruthy();
  view.rerender(tab(false));
  request.mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
  const edited = (selected: boolean) => (
    <TabBodySelectedContext value={selected}>
      <Report sha256="edited" published />
    </TabBodySelectedContext>
  );
  view.rerender(edited(false));
  await flush();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].sha256).toBe("edited");
  await advance(5000);
  expect(request).toHaveBeenCalledTimes(2);
  view.rerender(edited(true));
  await flush();
  expect(request).toHaveBeenCalledTimes(3);
  expect(screen.getByTitle("Report")).toBeTruthy();
});

it("forgets the failed version when new bytes arrive during hidden release", async () => {
  request
    .mockResolvedValueOnce({ kind: "unavailable", reason: "failed" })
    .mockImplementationOnce(() => new Promise(() => undefined));
  const view = render(tab(true));
  await flush();
  const first = latestServer();
  view.rerender(tab(false));
  await advance(16000);
  expect(screen.getByText(failureNotice)).toBeTruthy();
  const changed = (selected: boolean) => (
    <TabBodySelectedContext value={selected}>
      <Report sha256="new" published />
    </TabBodySelectedContext>
  );
  view.rerender(changed(false));
  await advance(16000);
  expect(latestServer()).toBe(first);
  expect(request).toHaveBeenCalledTimes(1);
  view.rerender(changed(true));
  await flush();
  expect(request.mock.calls[1][1].sha256).toBe("new");
  expect(retry()).toBeTruthy();
  expect(screen.queryByText(failureNotice)).toBeNull();
  expect(screen.getByText("Loading…")).toBeTruthy();
});

it("counts failed reads while a sibling edit holds up replacement registration", async () => {
  const shell = host.sandboxArtifacts;
  if (!shell) throw new Error("missing serving bridge");
  request.mockResolvedValue({ kind: "unavailable", reason: "failed" });
  const view = render(documentFrame);
  await flush();
  for (const delay of [1000, 2000, 4000, 7000]) await advance(delay);
  const registration = Promise.withResolvers<void>();
  const register = vi
    .spyOn(shell, "register")
    .mockReturnValueOnce(registration.promise);
  try {
    view.rerender(<Report sha256={entry.sha256} published sibling="edited" />);
    await advance(1100);
    expect(register).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(4);
    expect(retry()).toBeTruthy();
    expect(screen.getByText(failureNotice)).toBeTruthy();
    request.mockResolvedValue(bytes);
    registration.resolve();
    await flush();
    expect(onScreen("Report")).toBeTruthy();
  } finally {
    register.mockRestore();
  }
});

it("keeps the registration error while the first read is pending", async () => {
  const shell = host.sandboxArtifacts;
  if (!shell) throw new Error("missing serving bridge");
  const registration = Promise.withResolvers<void>();
  const register = vi
    .spyOn(shell, "register")
    .mockReturnValueOnce(registration.promise);
  const read = Promise.withResolvers<EpicReadArtifactObjectResponse>();
  request.mockReturnValueOnce(read.promise);
  try {
    render(documentFrame);
    await advance(15000);
    const notice = screen.getByText(failureNotice);
    registration.resolve();
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByText(failureNotice)).toBe(notice);
    read.resolve(bytes);
    await flush();
    expect(onScreen("Report")).toBeTruthy();
    expect(retry()).toBeNull();
  } finally {
    register.mockRestore();
  }
});

it.each(["Retry", "reopening"])(
  "keeps counting on a closed transport but waits for %s to ask again",
  async (action) => {
    task.setState({ hostTransportStatus: "closed" });
    request.mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
    render(documentFrame);
    await flush();
    await advance(15000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByText(failureNotice)).toBeTruthy();
    if (action === "Retry")
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    else act(() => task.setState({ hostTransportStatus: "open" }));
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(onScreen("Report")).toBeTruthy();
  },
);

it("stops rerendering for transport changes once the document arrives", async () => {
  const commit = vi.fn();
  request.mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
  render(
    <Profiler id="page" onRender={commit}>
      {documentFrame}
    </Profiler>,
  );
  await flush();
  commit.mockClear();
  act(() => task.setState({ hostTransportStatus: "reconnecting" }));
  expect(commit).toHaveBeenCalled();
  act(() => task.setState({ hostTransportStatus: "open" }));
  await advance(1000);
  await pageIn(onScreen("Report")).serve();
  commit.mockClear();
  act(() => task.setState({ hostTransportStatus: "reconnecting" }));
  expect(commit).not.toHaveBeenCalled();
});

it("keeps the failure and retry deadline when a sibling changes", async () => {
  request.mockResolvedValue({ kind: "unavailable", reason: "failed" });
  const view = render(documentFrame);
  await flush();
  for (const delay of [1000, 2000, 4000, 8000]) await advance(delay);
  const notice = screen.getByText(failureNotice);
  await advance(8000);
  request.mockImplementation(() => new Promise(() => undefined));
  view.rerender(
    <Report sha256={entry.sha256} published sibling="new-sibling" />,
  );
  await flush();
  await advance(6999);
  expect(screen.getByText(failureNotice)).toBe(notice);
  expect(request).toHaveBeenCalledTimes(5);
  await advance(1);
  expect(request).toHaveBeenCalledTimes(6);
  expect(screen.getByText(failureNotice)).toBe(notice);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await flush();
  expect(request).toHaveBeenCalledTimes(7);
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(retry()).toBeNull();
});

it.each([false, true])(
  "keeps a refusal through sibling edits (earlier failure %s)",
  async (failed) => {
    if (failed)
      request.mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
    request.mockRejectedValueOnce(rpcError("FORBIDDEN", false));
    const view = render(documentFrame);
    await flush();
    if (failed) await advance(1000);
    const notice = screen.getByText(failureNotice);
    view.rerender(<Report sha256={entry.sha256} published sibling="edited" />);
    await advance(30000);
    expect(request).toHaveBeenCalledTimes(failed ? 2 : 1);
    expect(screen.getByText(failureNotice)).toBe(notice);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(onScreen("Report")).toBeTruthy();
  },
);

it("starts a new wait when a different reader opens the same refused bytes", async () => {
  request.mockRejectedValueOnce(rpcError("FORBIDDEN", false));
  const view = render(documentFrame);
  await flush();
  await advance(20000);
  expect(screen.getByText(failureNotice)).toBeTruthy();
  request.mockResolvedValue({ kind: "unavailable", reason: "failed" });
  const reader = createHostObjectReader({ request, epicId: "other" });
  view.rerender(<Report sha256={entry.sha256} published reader={reader} />);
  await flush();
  expect(request).toHaveBeenCalledTimes(2);
  expect(retry()).toBeNull();
  await advance(15000);
  expect(screen.getByText(failureNotice)).toBeTruthy();
});

it("does not carry a failure into the first slow read of new bytes", async () => {
  request.mockResolvedValue({ kind: "unavailable", reason: "failed" });
  const view = render(documentFrame);
  await flush();
  await advance(15000);
  expect(screen.getByText(failureNotice)).toBeTruthy();
  request.mockImplementation(() => new Promise(() => undefined));
  view.rerender(<Report sha256="new-page" published />);
  await flush();
  await advance(15000);
  expect(retry()).toBeTruthy();
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(screen.queryByText(failureNotice)).toBeNull();
});

it("resumes a released server on reconnect with its previous backoff", async () => {
  request.mockResolvedValue({ kind: "unavailable", reason: "failed" });
  const view = render(tab(true));
  await flush();
  await advance(1000);
  const first = latestServer();
  view.rerender(tab(false));
  await advance(15000);
  act(() => task.setState({ hostTransportStatus: "reconnecting" }));
  view.rerender(tab(true));
  await flush();
  expect(latestServer()).not.toBe(first);
  expect(request).toHaveBeenCalledTimes(2);
  act(() => task.setState({ hostTransportStatus: "open" }));
  await flush();
  expect(request).toHaveBeenCalledTimes(3);
  await advance(3999);
  expect(request).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(request).toHaveBeenCalledTimes(4);
});

it("warns once per page and cause until the page recovers", async () => {
  const warn = vi.spyOn(appLogger, "warn");
  const debug = vi.spyOn(appLogger, "debug");
  try {
    request.mockRejectedValue(rpcError("RPC_ERROR", false));
    const view = render(documentFrame);
    await flush();
    view.rerender(<Report sha256={entry.sha256} published sibling="edited" />);
    await advance(1000);
    const server = latestServer();
    const read = (path: string) =>
      server.prepareDocument("site/" + path, new AbortController().signal);
    await read("details.html");
    request.mockRejectedValueOnce(rpcError("FORBIDDEN", true));
    await read("index.html");
    await read("index.html");
    const counts = () =>
      [warn, debug].map(
        (spy) =>
          spy.mock.calls.filter(
            ([msg]) => msg === "[artifact] object read threw",
          ).length,
      );
    expect(counts()).toEqual([3, 2]);
    request.mockResolvedValueOnce(bytes);
    expect(await read("index.html")).toBe("arrived");
    server.replaceManifest({
      files: { "index.html": { ...entry, sha256: "another" } },
    });
    await read("index.html");
    expect(counts()).toEqual([4, 2]);
  } finally {
    warn.mockRestore();
    debug.mockRestore();
  }
});

/** A reader of the same files on another computer, and what it is asked. */
function anotherReader() {
  const asked = vi.fn<ArtifactObjectRequest>().mockResolvedValue(bytes);
  return {
    asked,
    reader: createHostObjectReader({ request: asked, epicId: "task" }),
  };
}

function registrations() {
  const shell = host.sandboxArtifacts;
  if (!shell) throw new Error("missing serving bridge");
  const register = vi.spyOn(shell, "register");
  onTestFinished(() => register.mockRestore());
  return register;
}

it.each([
  { stylesheet: "failed", loads: 2 },
  { stylesheet: "arrived", loads: 1 },
])(
  "loads a whole page $loads time(s) across a new reader when its stylesheet $stylesheet",
  async ({ stylesheet, loads }) => {
    const register = registrations();
    const view = render(documentFrame);
    await flush();
    const frame = onScreen("Report");
    await pageIn(frame).serve();
    if (stylesheet === "failed")
      request.mockResolvedValueOnce({ kind: "unavailable", reason: "failed" });
    await serve("style.css");

    view.rerender(
      <Report
        sha256={entry.sha256}
        published
        reader={anotherReader().reader}
      />,
    );
    await flush();

    expect(register).toHaveBeenCalledTimes(loads);
    if (loads === 1) expect(onScreen("Report")).toBe(frame);
  },
);

it("keeps a linked page through a new reader, which alone reads the page Back returns to", async () => {
  const register = registrations();
  const fenced = (reader: typeof readSpan) =>
    fenceArtifactReadSpan(reader, () => true);
  const first = fenced(createHostObjectReader({ request, epicId: "task" }));
  const next = anotherReader();
  const second = fenced(next.reader);
  const view = render(
    <Report sha256={entry.sha256} published reader={first} />,
  );
  await flush();
  const frame = onScreen("Report");
  const page = pageIn(frame);
  await page.serve();
  await serve("details.html");
  page.load();
  page.notify("traycer/notifications/document-ready", {
    url: new URL("details.html", frame.src).href,
    height: 100,
  });
  await flush();

  view.rerender(<Report sha256={entry.sha256} published reader={second} />);
  await flush();

  expect(onScreen("Report")).toBe(frame);
  expect(register).toHaveBeenCalledTimes(1);
  const readBefore = request.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(frame.src).toContain("index.html");
  await serve("index.html");
  expect(next.asked.mock.calls.map((call) => call[1].sha256)).toEqual([
    "sha-page",
  ]);
  expect(request).toHaveBeenCalledTimes(readBefore);
});

it("loads again for a new reader while the page Back asked for is not there yet", async () => {
  const register = registrations();
  const view = render(documentFrame);
  await flush();
  const frame = onScreen("Report");
  const page = pageIn(frame);
  await page.serve();
  page.load();
  page.notify("traycer/notifications/document-ready", {
    url: new URL("details.html", frame.src).href,
    height: 100,
  });
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));

  view.rerender(
    <Report sha256={entry.sha256} published reader={anotherReader().reader} />,
  );
  await flush();

  expect(register).toHaveBeenCalledTimes(2);
});
