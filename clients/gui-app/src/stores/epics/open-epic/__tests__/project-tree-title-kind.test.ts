import { describe, expect, it } from "vitest";
import type { ChatProjection } from "../types";
import { projectTreeSlice } from "../projection-helpers";

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return {
    id,
    title: "",
    parentId: null,
    createdAt: 1,
    updatedAt: 1,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

function treeTitles(rows: readonly ChatProjection[]) {
  const tree = projectTreeSlice(
    { allIds: [], byId: {} },
    {
      allIds: rows.map((row) => row.id),
      byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    },
  );
  return (id: string): string | undefined => tree.nodeById[id]?.title;
}

describe("projectTreeSlice names an untitled chat by its kind", () => {
  it("reads New bot, New thread and Untitled worker", () => {
    const titleOf = treeTitles([
      chat("bot", {}),
      chat("thread", { chatKind: "thread" }),
      chat("child", { parentId: "bot", parentKind: "chat" }),
      chat("stated-agent", { chatKind: "agent" }),
    ]);

    expect(titleOf("bot")).toBe("New bot");
    expect(titleOf("thread")).toBe("New thread");
    expect(titleOf("child")).toBe("Untitled worker");
    expect(titleOf("stated-agent")).toBe("Untitled worker");
  });

  it("keeps Untitled agent for a chat whose parent the task does not hold", () => {
    const titleOf = treeTitles([
      chat("orphan", { parentId: "elsewhere", parentKind: "none" }),
    ]);

    expect(titleOf("orphan")).toBe("Untitled agent");
  });

  it("keeps Untitled agent for a chat still being moved in", () => {
    const titleOf = treeTitles([chat("moving", { pendingMove: true })]);

    expect(titleOf("moving")).toBe("Untitled agent");
  });

  it("keeps a real title as it is", () => {
    const titleOf = treeTitles([chat("bot", { title: "Triage" })]);

    expect(titleOf("bot")).toBe("Triage");
  });
});
