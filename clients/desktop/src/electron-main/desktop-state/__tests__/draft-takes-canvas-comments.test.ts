import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../desktop-state-service";
import { prepareDraftTake } from "../draft-takes";
import { FakeClock } from "./desktop-state-test-support";

const canvasComment = {
  annotationId: "canvas",
  source: { kind: "canvas" },
};
const pageComment = {
  annotationId: "page",
  source: { kind: "browser" },
};

function row(browserAnnotations: readonly object[]) {
  return {
    draftId: "draft",
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "sent" }] },
      ],
    },
    browserAnnotations,
    generation: 1,
    syncedGeneration: 0,
  };
}

/** Takes a message whose row a sibling has since edited to hold `siblings`. */
function keptBeside(siblings: readonly object[]): string | null | undefined {
  return prepareDraftTake(
    {
      address: { kind: "chat-composer", key: '["task","chat"]' },
      draftId: "draft",
      row: JSON.stringify({
        ...row([pageComment, canvasComment]),
        canvasWindowId: "w1",
      }),
      clearRevision: 0,
      observedEditId: null,
    },
    {
      draftId: "draft",
      row: JSON.stringify(row(siblings)),
      editId: "sibling:1",
      used: true,
      leased: true,
    },
    0,
  )?.kept;
}

it("keeps nothing back when a sibling's row lacks only the canvas comments", () => {
  expect(keptBeside([pageComment])).toBeNull();
});

it("keeps a sibling's row back when it lacks a comment of another kind", () => {
  expect(keptBeside([])).toEqual(expect.any(String));
});

it("brings back neither the text nor its comment after a Clear", async () => {
  const directory = await mkdtemp(join(tmpdir(), "traycer-canvas-clear-"));
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock: new FakeClock(10_000),
    logger: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
  });
  onTestFinished(async () => {
    await service.flush();
    await rm(directory, { recursive: true, force: true });
  });
  await service.load();

  const cleared = service.clear({ requestId: "clear" });
  const restored = service.restoreChatDraftTake(
    {
      address: {
        kind: "chat-composer",
        key: stampDraftKey("acct-a", '["task","chat"]'),
      },
      draftId: "draft",
      freshId: "fresh",
      clearRevision: 0,
      clearGeneration: 0,
      submitted: JSON.stringify({
        ...row([canvasComment]),
        canvasWindowId: "w1",
      }),
      kept: null,
    },
    true,
  );
  expect(restored).toBe(true);
  await cleared;
  await service.flush();

  expect(await readdir(directory)).not.toContain(
    "composer-drafts-by-task.json",
  );
});
