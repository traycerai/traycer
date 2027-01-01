import { afterEach, describe, expect, it } from "vitest";
import { CanvasFrameRegistry } from "../canvas-frame-registry";
import { LiveBoardRevisions } from "../live-board-revisions";
import { disposeBridges, realBridge } from "./canvas-edit-test-support";

const PAGE = "index.html";

afterEach(() => {
  disposeBridges();
});

/** A board showing `before`, while a write of its file is on its way. */
function keptBoard() {
  const registry = new CanvasFrameRegistry();
  registry.update(PAGE, { bridge: realBridge(), sha256: "before" });
  const revisions = new LiveBoardRevisions(registry);
  const write = Promise.withResolvers<void>();
  const written = revisions.keepDuring(PAGE, () => write.promise);
  const finish = (): Promise<void> => {
    write.resolve();
    return written;
  };
  return { registry, revisions, finish };
}

describe("a page let go of while its file is being written", () => {
  it("leaves the board at the file it was served meanwhile", async () => {
    const { registry, revisions, finish } = keptBoard();
    expect(revisions.hasAdopted(PAGE, "before", "after")).toBe(true);

    revisions.forget(PAGE);

    expect(registry.get(PAGE).sha256).toBe("after");
    await finish();
    expect(registry.get(PAGE).sha256).toBe("after");
  });

  it("leaves the board where it was when no other file was served", async () => {
    const { registry, revisions, finish } = keptBoard();

    revisions.forget(PAGE);

    await finish();
    expect(registry.get(PAGE).sha256).toBe("before");
  });
});
