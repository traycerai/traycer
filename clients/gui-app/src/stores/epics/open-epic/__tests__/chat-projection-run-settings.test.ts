import { describe, expect, it } from "vitest";
import { chatProjectionsEq } from "@/stores/epics/open-epic/projection-helpers";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const projection: ChatProjection = {
  id: "chat",
  title: "Chat",
  parentId: null,
  createdAt: 0,
  updatedAt: 0,
  userId: null,
  ownedByViewer: true,
  hostId: "host",
  isTitleEditedByUser: false,
  docResident: false,
  pendingMove: false,
  archivedAt: null,
  settings: null,
  runSettingsSummary: "claude",
};

describe("chat projection equality", () => {
  it("detects a changed record harness summary", () => {
    expect(
      chatProjectionsEq(projection, {
        ...projection,
        runSettingsSummary: "codex",
      }),
    ).toBe(false);
  });
});
