import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  useOpenIntroDrafts,
  type IntroDraft,
} from "@/components/task-bots/intro-drafts";
import {
  LANDING_DRAFT_PERSIST_KEY,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { installBrowserDraftOwner } from "@/stores/home/__tests__/browser-draft-storage.fixture";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { groupTaskList, taskListEnvironments } from "../task-list-grouping";
import { taskListTabRows } from "../task-list-tab-rows";

const VIEWER = "user-1";
const DRAFT_ID = "new-task-draft";

function environmentOf(
  kind: "personal" | "team",
  id: string,
  ownerId: string,
): EnvironmentDescriptorV11 {
  return {
    environmentId: id,
    ownerKind: kind === "team" ? "organization" : "user",
    ownerId,
    roomId: `room-${id}`,
    label: id,
    effectiveRole: "owner",
    kind,
    hostCount: 1,
    providerHandle: null,
  };
}

const ENVIRONMENTS = taskListEnvironments(
  [
    environmentOf("personal", "env-personal", VIEWER),
    environmentOf("team", "env-acme", "org-acme"),
  ],
  [],
);

const DRAFT_TAB: HeaderTab = {
  kind: "draft",
  id: DRAFT_ID,
  route: `/draft/${DRAFT_ID}`,
  name: "Untitled",
  icon: null,
  canDuplicate: true,
  canOpenInNewWindow: true,
};

const DRAFT_ITEM: HeaderStripItem = {
  kind: "tab",
  id: `item-${DRAFT_ID}`,
  tab: DRAFT_TAB,
};

const MARKER = {
  kind: "task",
  badgeColor: null,
  openedAt: 1,
  accountId: null,
  hostId: "host-a",
} as const;

/** The environment the list files the open new task under. */
function newTaskSection(
  introDrafts: readonly IntroDraft[],
  newTaskTeamId: string | null,
): string | undefined {
  const rows = taskListTabRows({
    stripRows: [{ itemId: DRAFT_ITEM.id, stripIndex: 0, memberOffset: 0 }],
    items: [DRAFT_ITEM],
    facts: new Map(),
    localHostById: new Map(),
    introDrafts,
    newTaskTeamId,
    environments: ENVIRONMENTS,
    viewerId: VIEWER,
    activeItemId: DRAFT_ITEM.id,
    assistantTaskId: null,
  });
  return groupTaskList({
    rows,
    environments: ENVIRONMENTS,
    viewerId: VIEWER,
    groupBy: "environment",
  }).environmentSections.find((section) =>
    section.rows.some((row) => row.id === DRAFT_ID),
  )?.key;
}

function openNewTaskDrafts(): readonly IntroDraft[] {
  return renderHook(() => useOpenIntroDrafts()).result.current;
}

beforeEach(() => {
  installBrowserDraftOwner(VIEWER);
});

afterEach(() => {
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  window.localStorage.clear();
});

describe("the open new task's row follows the computer picked in the composer", () => {
  it("lists under the team that owns the computer, and under Personal once the computer moves to the person's own", () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId(DRAFT_ID, null);
    useLandingDraftStore.getState().setDraftIntro(draftId, MARKER);
    const introDrafts = openNewTaskDrafts();

    expect(newTaskSection(introDrafts, "org-acme")).toBe("env-acme");
    expect(newTaskSection(introDrafts, null)).toBe("personal");
  });

  it("lists under Personal when the list has no environment for the team", () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId(DRAFT_ID, null);
    useLandingDraftStore.getState().setDraftIntro(draftId, MARKER);

    expect(newTaskSection(openNewTaskDrafts(), "org-unlisted")).toBe(
      "personal",
    );
  });

  it("lists a new task stored with an older build's environment under the composer's computer, not the stored one", async () => {
    window.localStorage.setItem(
      `${LANDING_DRAFT_PERSIST_KEY}:device-only`,
      JSON.stringify([
        {
          id: DRAFT_ID,
          content: { type: "doc", content: [{ type: "paragraph" }] },
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          composerMode: "chat",
          intro: {
            ...MARKER,
            environment: {
              id: "personal",
              bucket: "personal",
              ownerId: null,
              hostId: null,
            },
          },
        },
      ]),
    );
    await useLandingDraftStore.persist.rehydrate();
    const introDrafts = openNewTaskDrafts();
    expect(introDrafts.map(({ draftId }) => draftId)).toEqual([DRAFT_ID]);

    expect(newTaskSection(introDrafts, "org-acme")).toBe("env-acme");
  });
});
