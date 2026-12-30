import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  CANVAS_ARTIFACT_ID,
  CANVAS_COMMENT,
  onlyTileOf,
  PAY_BUTTON,
  showArtifactSurface,
  type ArtifactSurface,
} from "@/lib/comments/__tests__/attached-comment-test-support";
import { openAttachedComment } from "@/lib/comments/open-attached-comment";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const phone = vi.hoisted(() => ({ twoTilesFit: false }));
vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-mobile-layout-form")
  >()),
  readMobileTwoTilesFit: () => phone.twoTilesFit,
}));

const TASK = "task-phone";
const CHAT = "chat-phone";
const PLACE = {
  boardPath: CANVAS_COMMENT.source.boardPath,
  element: PAY_BUTTON,
  servedSha256: null,
};

let viewTabId = "";
const surfaces: ArtifactSurface[] = [];

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const canvas = useEpicCanvasStore.getState();
  viewTabId = canvas.openEpicTab(TASK, "Task");
  canvas.openTileInTab(viewTabId, {
    id: CHAT,
    instanceId: "instance-chat",
    type: "chat",
    name: "Chat",
    hostId: "host-test",
  });
});

afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.dispose();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

/** The press in the chat's tile, which names the phone's other slot. */
function openFromChat(): void {
  openAttachedComment(
    {
      epicId: TASK,
      artifact: {
        id: CANVAS_ARTIFACT_ID,
        kind: "canvas",
        title: "Checkout",
      },
      hostId: "host-test",
      mobileTarget: { tabId: viewTabId, slot: "secondary" },
    },
    PLACE,
  );
}

function surfaceIn(tileInstanceId: string): ArtifactSurface {
  const surface = showArtifactSurface({
    epicId: TASK,
    artifactId: CANVAS_ARTIFACT_ID,
    tileInstanceId,
  });
  surfaces.push(surface);
  return surface;
}

/** The ids of what the phone's two slots show. */
function slots(): ReadonlyArray<string | undefined> {
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  const primary = selectMobileTile(canvas);
  const secondary = selectMobileSecondaryTile(
    canvas,
    state.mobileSecondaryTileByTabId[viewTabId],
    primary,
  );
  return [primary?.ref.id, secondary?.ref.id];
}

describe("opening an attached comment on a phone", () => {
  it("opens the artifact in the other tile where two fit, keeping the chat's, and owes the place to that tile", () => {
    phone.twoTilesFit = true;

    openFromChat();

    expect(slots()).toEqual([CHAT, CANVAS_ARTIFACT_ID]);
    const chatSurface = surfaceIn("instance-chat");
    const artifactSurface = surfaceIn(
      onlyTileOf(viewTabId, CANVAS_ARTIFACT_ID).instanceId,
    );
    expect(chatSurface.places).toEqual([]);
    expect(artifactSurface.places).toEqual([PLACE]);
  });

  it("opens the artifact in front where one tile fits, with the chat's still open behind it", () => {
    phone.twoTilesFit = false;

    openFromChat();

    expect(slots()).toEqual([CANVAS_ARTIFACT_ID, undefined]);
    expect(onlyTileOf(viewTabId, CHAT).instanceId).toBe("instance-chat");
    expect(
      surfaceIn(onlyTileOf(viewTabId, CANVAS_ARTIFACT_ID).instanceId).places,
    ).toEqual([PLACE]);
  });
});
