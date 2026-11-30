import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { groupInputFromTask } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { FactoryBadge } from "../factory-badge";

const UNSET_FILL = "#7d8582";

function row(
  fields: Partial<Pick<ListTaskLight, "kind" | "appearance">>,
): ListTaskLight {
  return {
    epic: {
      light: {
        id: "epic-1",
        title: "A task",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "active",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "user-1",
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    ...fields,
  };
}

function tileFill(task: ListTaskLight): string | null {
  const listed = groupInputFromTask(task);
  if (listed === null) throw new Error("expected a listed row");
  const { container } = render(
    <FactoryBadge color={listed.badgeColor} className={undefined} />,
  );
  return container.querySelector("rect")?.getAttribute("fill") ?? null;
}

afterEach(() => {
  cleanup();
});

describe("a factory's tile", () => {
  it("draws a colour this app has no art for as the unset tile", () => {
    expect(
      tileFill(
        row({
          kind: "factory",
          appearance: { color: "a-colour-added-later", mascot: null },
        }),
      ),
    ).toBe(UNSET_FILL);
  });

  it("draws a colour this app knows in that colour", () => {
    expect(
      tileFill(
        row({ kind: "factory", appearance: { color: "green", mascot: null } }),
      ),
    ).not.toBe(UNSET_FILL);
  });
});

describe("a row that names no kind", () => {
  it("is a task", () => {
    expect(groupInputFromTask(row({}))?.kind).toBe("task");
  });
});
