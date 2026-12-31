import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import {
  epicListPinnedV10,
  epicReorderPinnedV10,
} from "@traycer/protocol/host/epic/contracts";
import {
  PINNED_TASKS_MAX,
  listPinnedTasksRequestSchema,
  listPinnedTasksResponseSchema,
  reorderPinnedTasksRequestSchema,
  reorderPinnedTasksResponseSchema,
} from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const MAX_SIGNED_BIGINT = "9223372036854775807";
const OVER_MAX_SIGNED_BIGINT = "9223372036854775808";

const PINNED_TASK_ROW = {
  epic: {
    light: {
      id: "epic-1",
      title: "Pinned epic",
      initialUserPrompt: "Pin this task",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "in_progress",
      createdAt: 1000,
      updatedAt: 1000,
      createdBy: "user-1",
      version: "1",
    },
    permission: null,
    repos: [],
    workspaces: [],
    roomInfo: null,
  },
  pinned: true,
};

describe("epic.listPinned@1.0 schemas", () => {
  it("parses a valid request and rejects missing version fields", () => {
    const request = {
      extensionPhaseVersion: "1.0.0",
      extensionEpicVersion: "4.0.0",
    };
    expect(listPinnedTasksRequestSchema.parse(request)).toEqual(request);
    expect(
      listPinnedTasksRequestSchema.safeParse({
        extensionPhaseVersion: "1.0.0",
      }).success,
    ).toBe(false);
    expect(
      listPinnedTasksRequestSchema.safeParse({
        extensionEpicVersion: "4.0.0",
      }).success,
    ).toBe(false);
  });

  it("parses valid response payloads across version and task count bounds", () => {
    expect(
      listPinnedTasksResponseSchema.parse({ version: "0", tasks: [] }),
    ).toEqual({ version: "0", tasks: [] });

    const atMax = listPinnedTasksResponseSchema.parse({
      version: MAX_SIGNED_BIGINT,
      tasks: Array.from({ length: PINNED_TASKS_MAX }, () => PINNED_TASK_ROW),
    });
    expect(atMax.version).toBe(MAX_SIGNED_BIGINT);
    expect(atMax.tasks).toHaveLength(PINNED_TASKS_MAX);
  });

  it.each(["abc", "-1", "01", "", OVER_MAX_SIGNED_BIGINT, 7])(
    "rejects invalid list response version %j",
    (version) => {
      expect(
        listPinnedTasksResponseSchema.safeParse({ version, tasks: [] }).success,
      ).toBe(false);
    },
  );

  it("rejects list responses exceeding PINNED_TASKS_MAX", () => {
    const tasks = Array.from(
      { length: PINNED_TASKS_MAX + 1 },
      () => PINNED_TASK_ROW,
    );
    expect(
      listPinnedTasksResponseSchema.safeParse({ version: "1", tasks }).success,
    ).toBe(false);
  });
});

describe("epic.reorderPinned@1.0 schemas", () => {
  it("accepts a valid reorder request up to the task id and array bounds", () => {
    const maxId = "a".repeat(36);
    const request = {
      taskIds: ["epic-1", maxId],
      expectedVersion: "7",
    };
    expect(reorderPinnedTasksRequestSchema.parse(request)).toEqual(request);

    const atMax = {
      taskIds: Array.from({ length: PINNED_TASKS_MAX }, () => "epic-1"),
      expectedVersion: MAX_SIGNED_BIGINT,
    };
    expect(reorderPinnedTasksRequestSchema.safeParse(atMax).success).toBe(true);
  });

  it("rejects empty taskIds and taskIds exceeding PINNED_TASKS_MAX", () => {
    expect(
      reorderPinnedTasksRequestSchema.safeParse({
        taskIds: [],
        expectedVersion: "0",
      }).success,
    ).toBe(false);
    expect(
      reorderPinnedTasksRequestSchema.safeParse({
        taskIds: Array.from({ length: PINNED_TASKS_MAX + 1 }, () => "epic-1"),
        expectedVersion: "0",
      }).success,
    ).toBe(false);
  });

  it("rejects empty or overlong task ids", () => {
    expect(
      reorderPinnedTasksRequestSchema.safeParse({
        taskIds: [""],
        expectedVersion: "1",
      }).success,
    ).toBe(false);
    expect(
      reorderPinnedTasksRequestSchema.safeParse({
        taskIds: ["a".repeat(37)],
        expectedVersion: "1",
      }).success,
    ).toBe(false);
  });

  it.each(["-1", "01", "", OVER_MAX_SIGNED_BIGINT, 1])(
    "rejects invalid expectedVersion %j",
    (expectedVersion) => {
      expect(
        reorderPinnedTasksRequestSchema.safeParse({
          taskIds: ["epic-1"],
          expectedVersion,
        }).success,
      ).toBe(false);
    },
  );

  it("parses both saved and refused responses and rejects malformed ones", () => {
    expect(
      reorderPinnedTasksResponseSchema.parse({ saved: true, version: "8" }),
    ).toEqual({ saved: true, version: "8" });
    expect(reorderPinnedTasksResponseSchema.parse({ saved: false })).toEqual({
      saved: false,
    });

    expect(
      reorderPinnedTasksResponseSchema.safeParse({ saved: true }).success,
    ).toBe(false);
    expect(
      reorderPinnedTasksResponseSchema.safeParse({
        saved: true,
        version: OVER_MAX_SIGNED_BIGINT,
      }).success,
    ).toBe(false);
    expect(
      reorderPinnedTasksResponseSchema.safeParse({ saved: "false" }).success,
    ).toBe(false);
  });
});

describe("hostRpcRegistry entries for epic.listPinned and epic.reorderPinned", () => {
  it("registers both optional @1.0 contracts and passes single-slice validation", () => {
    const listPinnedSlice = {
      "epic.listPinned": hostRpcRegistry["epic.listPinned"],
    };
    const reorderPinnedSlice = {
      "epic.reorderPinned": hostRpcRegistry["epic.reorderPinned"],
    };
    expect(() => validateVersionedRpcRegistry(listPinnedSlice)).not.toThrow();
    expect(() =>
      validateVersionedRpcRegistry(reorderPinnedSlice),
    ).not.toThrow();

    expect(listPinnedSlice["epic.listPinned"].degrade).toEqual({
      kind: "unsupported",
    });
    expect(listPinnedSlice["epic.listPinned"][1].latestMinor).toBe(0);
    expect(listPinnedSlice["epic.listPinned"][1].versions[0].contract).toBe(
      epicListPinnedV10,
    );
    expect(
      listPinnedSlice["epic.listPinned"][1].versions[0]
        .upgradeFromPreviousVersion,
    ).toBeNull();

    expect(reorderPinnedSlice["epic.reorderPinned"].degrade).toEqual({
      kind: "unsupported",
    });
    expect(reorderPinnedSlice["epic.reorderPinned"][1].latestMinor).toBe(0);
    expect(
      reorderPinnedSlice["epic.reorderPinned"][1].versions[0].contract,
    ).toBe(epicReorderPinnedV10);
    expect(
      reorderPinnedSlice["epic.reorderPinned"][1].versions[0]
        .upgradeFromPreviousVersion,
    ).toBeNull();
  });
});
