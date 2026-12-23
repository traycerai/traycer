import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MentionMenuEntry } from "@/lib/composer/mentions";
import { MentionMenuItem } from "../mention-menu-item";

const HOUR_MS = 60 * 60 * 1000;

function entry(fields: {
  updatedAt: number | null;
  archived: boolean;
  detail: string;
  dormant: boolean;
}): MentionMenuEntry {
  return {
    id: "chat:epic-1:c1",
    labelPrefix: null,
    label: "Planning agent",
    detail: fields.detail,
    description: "",
    searchText: null,
    disabledReason: null,
    icon: createElement("span"),
    action: { kind: "navigate", step: { kind: "root" } },
    updatedAt: fields.updatedAt,
    archived: fields.archived,
    dormant: fields.dormant,
    preview: null,
  };
}

function entryWithId(id: string, updatedAt: number): MentionMenuEntry {
  return {
    ...entry({ updatedAt, archived: false, detail: "", dormant: false }),
    id,
  };
}

describe("MentionMenuItem", () => {
  it("renders the last-activity time on the compact ladder", () => {
    render(
      <MentionMenuItem
        entry={entry({
          updatedAt: Date.now() - 2 * HOUR_MS,
          archived: false,
          detail: "",
          dormant: false,
        })}
      />,
    );
    expect(screen.getByText("2h")).toBeTruthy();
    expect(screen.queryByText("Archived")).toBeNull();
  });

  it("renders the Archived badge alongside detail and time", () => {
    render(
      <MentionMenuItem
        entry={entry({
          updatedAt: Date.now() - 3 * 24 * HOUR_MS,
          archived: true,
          detail: "Claude Code",
          dormant: false,
        })}
      />,
    );
    expect(screen.getByText("Archived")).toBeTruthy();
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("3d")).toBeTruthy();
  });

  it("renders the dormant Moon glyph for a dormant browser tab", () => {
    render(
      <MentionMenuItem
        entry={entry({
          updatedAt: null,
          archived: false,
          detail: "https://docs.example.com",
          dormant: true,
        })}
      />,
    );
    expect(screen.getByLabelText("Browser asleep")).toBeTruthy();
  });

  it("resamples the time when a ranked reorder puts a different Agent in the row", () => {
    // The menu keys rows by index, so a query change while the picker stays
    // open reuses this component instance for a different Agent. The frozen
    // label must follow the entry, not the row position.
    const { container, rerender } = render(
      <MentionMenuItem
        entry={entryWithId("chat:epic-1:agent-a", Date.now() - 5 * HOUR_MS)}
      />,
    );
    expect(container.textContent).toContain("5h");

    rerender(
      <MentionMenuItem
        entry={entryWithId(
          "chat:epic-1:agent-b",
          Date.now() - 6 * 24 * HOUR_MS,
        )}
      />,
    );

    expect(container.textContent).toContain("6d");
    expect(container.textContent).not.toContain("5h");
  });

  it("renders no time slot for rows without an activity clock", () => {
    render(
      <MentionMenuItem
        entry={entry({
          updatedAt: null,
          archived: false,
          detail: "src/lib",
          dormant: false,
        })}
      />,
    );
    expect(screen.getByText("src/lib")).toBeTruthy();
    expect(screen.queryByText("now")).toBeNull();
  });
});
