import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  EPIC_ID,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type {
  ArtifactOperationSegment,
  ChatMessage,
} from "@/stores/composer/chat-store";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const DAY = new Date(2026, 11, 16, 10).getTime();

function operation(
  id: string,
  title: string,
  changedAt: number,
): ArtifactOperationSegment {
  return {
    id: `operation-${id}`,
    kind: "artifact_operation",
    operation: "update",
    artifactKind: "ticket",
    artifactId: id,
    title,
    change: null,
    changedAt,
  };
}

function artifact(id: string, title: string): ArtifactProjection {
  return {
    id,
    kind: "ticket",
    title,
    folderName: id,
    parentId: null,
    artifactRoomId: null,
    createdAt: DAY,
    updatedAt: DAY,
    status: 0,
    createdManually: false,
  };
}

describe("Detailed artifact operation cards", () => {
  it("keeps one open card for each document change without the Focused skin", async () => {
    const messages: ChatMessage[] = [
      userRow(0, "Update the documents.", DAY),
      {
        ...makeMessageAt(1, "assistant", DAY + 10),
        completedAt: DAY + 20,
        segments: [
          operation("ticket-a", "Document alpha", DAY + 11),
          operation("ticket-b", "Document beta", DAY + 12),
          operation("ticket-c", "Document gamma", DAY + 13),
        ],
      },
    ];
    mount({ ...scene(null, messages), courierSkin: false });
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected open task session");
    const artifacts = [
      artifact("ticket-a", "Document alpha"),
      artifact("ticket-b", "Document beta"),
      artifact("ticket-c", "Document gamma"),
    ];
    handle.store.setState((state) => ({
      artifacts: {
        ...state.artifacts,
        allIds: artifacts.map((item) => item.id),
        byId: Object.fromEntries(artifacts.map((item) => [item.id, item])),
      },
    }));
    await settle();

    expect(
      screen.getAllByRole("button", { name: /^Open Document / }),
    ).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: "Open Document alpha" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open Document beta" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open Document gamma" }),
    ).toBeTruthy();
  });
});
