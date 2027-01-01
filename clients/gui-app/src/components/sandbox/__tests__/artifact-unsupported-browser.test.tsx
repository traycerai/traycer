import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CanvasBoardFrame } from "@/components/canvas-artifact/canvas-frame";
import { ArtifactPagesFrame } from "@/components/html-artifact/artifact-pages-frame";
import { ArtifactPagesUnsupportedError } from "@/lib/sandbox/artifact-pages/worker-artifacts";
import { RunnerHostContext } from "@/providers/runner-host-context";
import type { SandboxSource } from "../sandbox-frame";
import {
  advance,
  installServedPageHooks,
  readSpan,
  runnerHost,
} from "./served-page-test-support";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

installServedPageHooks();

const source: SandboxSource = {
  kind: "artifact",
  artifactId: "art",
  treePath: "",
  entryPath: "index.html",
  manifest: {
    files: {
      "index.html": {
        sha256: "sha-page",
        byteLength: 0,
        mediaType: "text/html",
        status: "published",
      },
    },
  },
  readSpan,
  resolveOutsideReference: () => null,
};

const NOTICE =
  "This browser can't open this artifact. Open it in the desktop app.";

/** A browser that cannot run the worker the pages are served by. */
function unsupportedBrowser() {
  const host = runnerHost();
  if (host.sandboxArtifacts === null) throw new Error("no serving bridge");
  vi.spyOn(host.sandboxArtifacts, "register").mockRejectedValue(
    new ArtifactPagesUnsupportedError(),
  );
  return host;
}

/** Past the "Loading…" and "Retry" waits of a page that is being read. */
async function expectOnlyTheNotice(): Promise<void> {
  await advance(1_000);
  await advance(30_000);
  expect(screen.getByText(NOTICE)).toBeTruthy();
  expect(screen.queryByText("Loading…")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
}

describe("an artifact in a browser that cannot show it", () => {
  it("leaves the notice of a folder page uncovered", async () => {
    render(
      <RunnerHostContext value={unsupportedBrowser()}>
        <ArtifactPagesFrame
          commenting={false}
          onCommentPage={null}
          onStatus={() => undefined}
          onBridge={() => undefined}
          onTextSelection={null}
          onFrame={null}
          overlay={null}
          sourceEquivalent={undefined}
          title="Report"
          source={source}
        />
      </RunnerHostContext>,
    );

    await expectOnlyTheNotice();
  });

  it("leaves the notice of a canvas board uncovered and gives up its slot", async () => {
    const onStatus = vi.fn();
    render(
      <RunnerHostContext value={unsupportedBrowser()}>
        <CanvasBoardFrame
          path="index.html"
          title="Board"
          source={source}
          events={{
            onBridge: () => undefined,
            onStatus,
            onEditPointer: () => undefined,
          }}
          fullscreen={false}
          mode="edit"
          navigation={undefined}
        />
      </RunnerHostContext>,
    );

    await expectOnlyTheNotice();
    expect(onStatus.mock.calls).toEqual([["index.html", "unsupported"]]);
  });
});
