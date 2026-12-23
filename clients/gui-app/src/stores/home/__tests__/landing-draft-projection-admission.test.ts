import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import {
  resetLandingDraftRetirementsForTests,
  retireLandingDraftForRetract,
} from "@/lib/drafts/landing-draft-retirement";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  applyLandingDraftDesktopProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const HOST_ID = "host-projection-admission";

/** Main's side of the landing sends, holding these drafts as retired. */
function installMain(retired: Set<string>, batchReplies: boolean) {
  const call = vi.fn((request: LandingSendsRequest): LandingSendsResponse => {
    switch (request.kind) {
      case "check-drafts":
        return batchReplies
          ? {
              kind: "drafts-checked",
              allowedIds: request.draftIds.filter((id) => !retired.has(id)),
            }
          : { kind: "unavailable", reason: "reply lost" };
      case "check-draft":
        return {
          kind: "draft-checked",
          delivered: retired.has(request.draftId),
        };
      default:
        return { kind: "unavailable", reason: "fixture" };
    }
  });
  installDesktopLandingSends({
    call,
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: () => ({ dispose: () => undefined }),
  });
  call.mockClear();
  return () => {
    const kinds = call.mock.calls.map(([request]) => request.kind);
    call.mockClear();
    return kinds;
  };
}

function openIds(): readonly string[] {
  return useLandingDraftStore
    .getState()
    .drafts.map(({ id }) => id)
    .toSorted();
}

/** Applies a snapshot of these drafts: whole, or naming only `restored`. */
function project(
  ids: readonly string[],
  restored: readonly string[] | undefined,
): readonly string[] {
  applyLandingDraftDesktopProjection({
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    activeLandingDraftId: null,
    landingDraftsRestored: restored,
    landingDrafts: ids.map((id, index) => ({
      id,
      mirrorHostId: HOST_ID,
      lastTouchedAt: index + 1,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
      },
      selection: null,
      settings: null,
      workspace: null,
      closed: false,
    })),
  });
  return openIds();
}

function reset(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  resetLandingDraftRetirementsForTests();
}

beforeEach(reset);
afterEach(reset);

it("asks main about a snapshot's drafts once and leaves out the retired one", () => {
  const takeCalls = installMain(new Set(["b"]), true);
  expect(project(["a", "b", "c"], undefined)).toEqual(["a", "c"]);
  expect(takeCalls()).toEqual(["check-drafts"]);
});

it("asks about each draft when the shared answer is lost", () => {
  const takeCalls = installMain(new Set(["b"]), false);
  expect(project(["a", "b", "c"], undefined)).toEqual(["a", "c"]);
  expect(takeCalls()).toEqual([
    "check-drafts",
    "check-draft",
    "check-draft",
    "check-draft",
  ]);
});

it("asks about each draft, and hands over the receipt, when one was retired only here", () => {
  const takeCalls = installMain(new Set(), true);
  retireLandingDraftForRetract("b", HOST_ID);
  expect(project(["a", "b", "c"], undefined)).toEqual(["a", "c"]);
  expect(takeCalls()).toEqual([
    "check-draft",
    "check-draft",
    "retire-draft",
    "check-draft",
  ]);
});

it("asks main again for every snapshot, so a later retirement is dropped", () => {
  const retired = new Set<string>();
  installMain(retired, true);
  expect(project(["a", "b", "c"], undefined)).toEqual(["a", "b", "c"]);
  retired.add("b");
  expect(project(["a", "b", "c"], undefined)).toEqual(["a", "c"]);
});

it("restores none, and asks about none again, when main allows no draft", () => {
  const takeCalls = installMain(new Set(["a", "b", "c"]), true);
  expect(project(["a", "b", "c"], undefined)).toEqual([]);
  expect(takeCalls()).toEqual(["check-drafts"]);
});

it("asks once about the drafts a change names, and leaves out the retired one", () => {
  const takeCalls = installMain(new Set(["c"]), true);
  expect(project(["a"], undefined)).toEqual(["a"]);
  takeCalls();
  expect(project(["a", "b", "c", "d"], ["b", "c", "d"])).toEqual([
    "a",
    "b",
    "d",
  ]);
  expect(takeCalls()).toEqual(["check-drafts"]);
});
