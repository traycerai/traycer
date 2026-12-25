import "../../../../../live/__tests__/browser-globals";
import { describe, expect, it, vi } from "vitest";
import {
  fileEditPermissionRequest,
  inputRequest,
  permissionRequest,
  questionInput,
  choiceField,
  type PermissionRequest,
} from "@/stores/chats/__tests__/request-test-support";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { requestSubject, requestTitle, workersAsking } from "../requests";

// The hooks beside this logic reach React Native.
vi.mock("../../context", () => ({}));
vi.mock("../session", () => ({}));
vi.mock("../../../../../live/directory/task", () => ({}));

function chat(
  id: string,
  parentId: string | null,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title: `Title ${id}`,
    parentId,
    parentKind: parentId === null ? "none" : "chat",
    createdAt: 0,
    updatedAt: 0,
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

function slice(...chats: readonly ChatProjection[]): ChatsSlice {
  return {
    byId: Object.fromEntries(chats.map((one) => [one.id, one])),
    allIds: chats.map((one) => one.id),
  };
}

function asking(...ids: readonly string[]): ReadonlyMap<string, unknown> {
  return new Map(ids.map((id) => [id, null]));
}

describe("workersAsking", () => {
  it("finds workers at any depth, through ones that ask nothing", () => {
    const chats = slice(
      chat("grandchild", "child", { hostId: "host-b" }),
      chat("root", null, {}),
      chat("child", "root", {}),
    );
    expect(workersAsking(chats, "root", asking("grandchild"))).toEqual([
      { id: "grandchild", hostId: "host-b", name: "Title grandchild" },
    ]);
  });

  it("leaves out the chat's own requests and other chats' workers", () => {
    const chats = slice(
      chat("root", null, {}),
      chat("other", null, {}),
      chat("stranger", "other", {}),
    );
    expect(
      workersAsking(chats, "root", asking("root", "other", "stranger")),
    ).toEqual([]);
  });

  it("stops at a child that is not a worker, with all below it", () => {
    const chats = slice(
      chat("root", null, {}),
      chat("bot", "root", { chatKind: "bot" }),
      chat("below-bot", "bot", {}),
    );
    expect(workersAsking(chats, "root", asking("bot", "below-bot"))).toEqual(
      [],
    );
  });

  it("looks below a worker whose computer is unknown without listing it", () => {
    const chats = slice(
      chat("root", null, {}),
      chat("unplaced", "root", { hostId: null }),
      chat("placed", "unplaced", {}),
    );
    expect(
      workersAsking(chats, "root", asking("unplaced", "placed")).map(
        ({ id }) => id,
      ),
    ).toEqual(["placed"]);
  });
});

function toolRequest(toolName: string, description: string): PermissionRequest {
  const base = permissionRequest("tool", {});
  const { approval } = base.payload;
  if (approval.kind !== "tool") throw new Error("Expected a tool approval.");
  return {
    ...base,
    payload: {
      ...base.payload,
      approval: {
        kind: "tool",
        card: { ...approval.card, toolName, description },
      },
    },
  };
}

describe("requestTitle", () => {
  it("falls back from a missing title to the first field's label", () => {
    const fields = [
      choiceField("first", { label: "Which branch?" }),
      choiceField("second", { label: "When?" }),
    ];
    expect(
      requestTitle(inputRequest("one", questionInput(null, fields), {}), []),
    ).toBe("Which branch?");
    expect(
      requestTitle(
        inputRequest("two", questionInput("Release", fields), {}),
        [],
      ),
    ).toBe("Release");
  });

  it("shortens an edited file's path against the roots", () => {
    const title = requestTitle(
      fileEditPermissionRequest("edit", ["/work/repo/src/app.ts"], {}),
      ["/work/repo"],
    );
    expect(title).toContain("src/app.ts");
    expect(title).not.toContain("/work/repo");
  });

  it("names the tool when its call has no description", () => {
    expect(requestTitle(toolRequest("WebSearch", ""), [])).toBe("WebSearch");
  });
});

describe("requestSubject", () => {
  it("draws a worker's tool call as an undecided row on its block", () => {
    expect(
      requestSubject(toolRequest("bash", "Apply the migration")),
    ).toMatchObject({
      kind: "tool",
      segment: {
        id: "block-tool",
        kind: "approval",
        toolName: "bash",
        description: "Apply the migration",
        decision: null,
      },
    });
  });

  it("keeps a worker's edit as its paths and operation", () => {
    expect(
      requestSubject(
        fileEditPermissionRequest("edit", ["/work/repo/src/app.ts"], {}),
      ),
    ).toEqual({
      kind: "fileEdit",
      paths: ["/work/repo/src/app.ts"],
      operation: "edit",
    });
  });
});
