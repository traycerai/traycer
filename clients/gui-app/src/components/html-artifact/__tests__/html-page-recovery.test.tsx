import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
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
  readSpan,
  runnerHost,
  type ServedPage,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { HtmlArtifactFrame } from "../html-artifact-frame";

interface Connection {
  readonly hostTransportStatus: StreamConnectionStatus;
}
const task = createStore<Connection>(() => ({ hostTransportStatus: "open" }));

vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: <T,>(selector: (state: Connection) => T) =>
    useStore(task, selector),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

installServedPageHooks();
beforeEach(() => {
  task.setState({ hostTransportStatus: "open" });
});
const host = runnerHost();
const entry = {
  sha256: "sha-page",
  mediaType: "text/html",
  byteLength: 10,
  status: "published",
} as const;
function report(sha256: string) {
  return (
    <RunnerHostContext value={host}>
      <HtmlArtifactFrame
        title="Report"
        source={{
          kind: "artifact",
          artifactId: "report",
          treePath: "site",
          entryPath: "index.html",
          readSpan,
          manifest: {
            files: {
              "index.html": { ...entry, sha256 },
              "details.html": { ...entry, sha256: "sha-details" },
            },
          },
          resolveOutsideReference: () => null,
        }}
      />
    </RunnerHostContext>
  );
}

const documentFrame = report(entry.sha256);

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

it("keeps the failure notice through retries and leaves the loaded document alone", async () => {
  render(tab(true));
  await flush();
  const first = onScreen("Report");
  let frame = first;
  waiting(pageIn(frame), frame.src);
  const notice = screen.getByText(failureNotice);
  const retry = screen.getByRole("button", { name: "Retry" });
  for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
    if (frame !== first) waiting(pageIn(frame), frame.src);
    expect(screen.getByRole("button", { name: "Retry" })).toBe(retry);
    await advance(delay - 1);
    expect(onScreen("Report")).toBe(frame);
    await advance(1);
    const next = onScreen("Report");
    expect(next).not.toBe(frame);
    expect(next.src).toContain("index.html");
    expect(screen.getByText(failureNotice)).toBe(notice);
    frame = next;
  }
  await pageIn(frame).serve();
  expect(screen.queryByText(failureNotice)).toBeNull();
  act(() => task.setState({ hostTransportStatus: "reconnecting" }));
  act(() => task.setState({ hostTransportStatus: "open" }));
  await advance(60_000);
  expect(onScreen("Report")).toBe(frame);
});

it("pauses while hidden, wakes on reconnect and stops on a refusal", async () => {
  const view = render(tab(true));
  await flush();
  const frame = onScreen("Report");
  waiting(pageIn(frame), frame.src);
  view.rerender(tab(false));
  await advance(60_000);
  expect(onScreen("Report")).toBe(frame);
  act(() => task.setState({ hostTransportStatus: "reconnecting" }));
  view.rerender(tab(true));
  await advance(60_000);
  expect(onScreen("Report")).toBe(frame);
  act(() => task.setState({ hostTransportStatus: "open" }));
  await flush();
  const next = onScreen("Report");
  expect(next).not.toBe(frame);
  const page = pageIn(next);
  page.open();
  page.notify("traycer/notifications/page-unreachable", {});
  await advance(60_000);
  expect(screen.getByText(failureNotice)).toBeTruthy();
  expect(onScreen("Report")).toBe(next);
});

it("drops a late answer after Back leaves the page being retried", async () => {
  render(tab(true));
  await flush();
  const first = onScreen("Report");
  const initial = pageIn(first);
  initial.open();
  waiting(initial, new URL("details.html", first.src).href);
  await advance(1000);
  const pending = pageIn(onScreen("Report"));
  expect(pending.iframe.src).toContain("details.html");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await flush();
  const home = onScreen("Report");
  await pageIn(home).serve();
  pending.ready();
  await advance(60_000);
  expect(onScreen("Report").src).toContain("index.html");
  expect(
    screen.getByRole("button", { name: "Back" }).hasAttribute("disabled"),
  ).toBe(true);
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

it("lets Retry act immediately without a second request from the old timer", async () => {
  const view = render(tab(true));
  await flush();
  const first = onScreen("Report");
  waiting(pageIn(first), first.src);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await flush();
  const next = onScreen("Report");
  expect(next).not.toBe(first);
  await advance(2_000);
  expect(onScreen("Report")).toBe(next);
  waiting(pageIn(next), next.src);
  view.unmount();
  await advance(60_000);
  expect(screen.queryByTitle("Report")).toBeNull();
});

it("retires the old retry when a new version of the same page starts loading", async () => {
  const view = render(tab(true));
  await flush();
  const first = onScreen("Report");
  waiting(pageIn(first), first.src);
  await advance(900);

  view.rerender(
    <TabBodySelectedContext value>
      {report("sha-replacement")}
    </TabBodySelectedContext>,
  );
  await flush();
  const replacement = onScreen("Report");
  expect(replacement).not.toBe(first);
  await advance(101);
  expect(onScreen("Report")).toBe(replacement);

  waiting(pageIn(replacement), replacement.src);
  await advance(999);
  expect(onScreen("Report")).toBe(replacement);
  await advance(1);
  const retry = onScreen("Report");
  expect(retry).not.toBe(replacement);
  await pageIn(retry).serve();
  expect(screen.queryByText(failureNotice)).toBeNull();
});
