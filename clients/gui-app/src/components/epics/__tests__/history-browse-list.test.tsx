import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import { HistoryBrowseList } from "@/components/epics/history-browse-list";
import type {
  HistoryFilterOption,
  HistoryFilterSection,
} from "@/components/epics/history-filter-sections";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { organizationContextOf } from "@/__tests__/organization-label-fixtures";

function option(
  value: string,
  rest: Partial<HistoryFilterOption>,
): HistoryFilterOption {
  return {
    value,
    label: value,
    icon: null,
    count: null,
    detail: null,
    host: null,
    ...rest,
  };
}

function computer(
  name: string,
  kind: "computer" | "sandbox",
  removed: boolean,
): HistoryFilterOption {
  return option(name, { host: { kind, local: false, removed } });
}

const COMPUTERS = [
  computer("studio-mac", "computer", false),
  computer("review-sandbox", "sandbox", false),
  computer("old-laptop", "computer", true),
  computer("old-sandbox", "sandbox", true),
];

interface HarnessProps {
  readonly section: Pick<HistoryFilterSection, "group" | "options"> &
    Partial<Pick<HistoryFilterSection, "canAdd" | "note">>;
  readonly initiallySelected: ReadonlyArray<string>;
  readonly onLeave: () => void;
}

function Harness(props: HarnessProps): ReactElement {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(props.initiallySelected),
  );
  return (
    <HistoryBrowseList
      leave="close"
      onLeave={props.onLeave}
      section={{
        heading: "Section",
        mode: null,
        onModeChange: null,
        canAdd: true,
        note: null,
        ...props.section,
        selected,
        onToggle: (value) =>
          setSelected((now) => {
            const next = new Set(now);
            if (!next.delete(value)) next.add(value);
            return next;
          }),
      }}
    />
  );
}

function renderList(
  props: HarnessProps,
  organization: OrganizationContextValue | null,
) {
  render(
    <TooltipProvider>
      <OrganizationContext value={organization}>
        <Harness {...props} />
      </OrganizationContext>
    </TooltipProvider>,
  );
  return userEvent.setup();
}

/** The names of the drawn rows, in list order. */
function rows(): ReadonlyArray<string> {
  return screen.queryAllByRole("option").map((row) => row.textContent);
}

function row(name: string | RegExp): HTMLElement {
  return screen.getByRole("option", { name });
}

function ticked(): ReadonlyArray<string> {
  return screen
    .queryAllByRole("option", { selected: true })
    .map((element) => element.textContent);
}

function highlighted(search: HTMLElement): string | null {
  const id = search.getAttribute("aria-activedescendant");
  return id === null
    ? null
    : (document.getElementById(id)?.textContent ?? null);
}

// jsdom lays nothing out. The virtual list reads its pane and rows from
// `offsetHeight`; every list here fits inside this one pane.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.getAttribute("role") === "listbox" ? 640 : 36;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("HistoryBrowseList", () => {
  it("narrows computers by type and search, and leaves removed ones out until asked", async () => {
    const user = renderList(
      {
        section: { group: "host", options: COMPUTERS },
        initiallySelected: [],
        onLeave: () => undefined,
      },
      null,
    );
    const search = screen.getByRole("combobox");
    const count = screen.getByRole("status");

    expect(rows()).toEqual(["studio-mac", "review-sandbox"]);
    expect(count.textContent).toBe("2");

    await user.type(search, "old");
    expect(rows()).toEqual(["old-laptopRemoved", "old-sandboxRemoved"]);
    expect(count.textContent).toBe("2 matches");
    await user.type(search, "-lap");
    expect(count.textContent).toBe("1 match");

    await user.clear(search);
    await user.click(screen.getByRole("button", { name: "Computers" }));
    expect(rows()).toEqual(["studio-mac"]);
    await user.click(screen.getByRole("button", { name: "Sandboxes" }));
    expect(rows()).toEqual(["review-sandbox"]);
    await user.click(screen.getByRole("button", { name: "Removed" }));
    expect(rows()).toEqual(["old-laptopRemoved", "old-sandboxRemoved"]);
  });

  it("opens on Removed, and returns there, when every computer is removed", async () => {
    const user = renderList(
      {
        section: {
          group: "host",
          options: COMPUTERS.filter((entry) => entry.host?.removed),
        },
        initiallySelected: [],
        onLeave: () => undefined,
      },
      null,
    );
    const gone = ["old-laptopRemoved", "old-sandboxRemoved"];
    expect(rows()).toEqual(gone);

    await user.type(screen.getByRole("combobox"), "studio");
    expect(rows()).toEqual([]);
    await user.click(
      screen.getByRole("button", { name: "Clear search and filters" }),
    );
    expect(rows()).toEqual(gone);
    screen.getByRole("button", { name: "Removed", pressed: true });
  });

  it("is driven from the search box without closing, and keeps Escape to itself", async () => {
    const onLeave = vi.fn();
    const user = renderList(
      {
        section: {
          group: "repo",
          options: [
            option("alpha", {}),
            option("beta", {}),
            option("gamma", {}),
          ],
        },
        initiallySelected: [],
        onLeave,
      },
      null,
    );
    const search = screen.getByRole<HTMLInputElement>("combobox");
    expect(document.activeElement).toBe(search);

    // With no row highlighted, Space is part of the search.
    await user.keyboard(" ");
    expect(search.value).toBe(" ");
    expect(ticked()).toEqual([]);
    await user.clear(search);

    await user.keyboard("{ArrowUp}");
    expect(highlighted(search)).toBe("gamma");
    await user.keyboard("{ArrowDown}");
    expect(highlighted(search)).toBe("alpha");

    await user.keyboard("{Enter}");
    expect(ticked()).toEqual(["alpha"]);
    await user.keyboard("{ArrowDown} ");
    expect(ticked()).toEqual(["alpha", "beta"]);
    await user.keyboard(" ");
    expect(ticked()).toEqual(["alpha"]);
    expect(search.value).toBe("");
    expect(onLeave).not.toHaveBeenCalled();

    await user.keyboard("gam{Enter}");
    expect(ticked()).toEqual(["gamma"]);
    expect(onLeave).not.toHaveBeenCalled();

    // An enclosing dialog dismisses on document capture unless it sees this.
    const prevented: boolean[] = [];
    const listen = (event: KeyboardEvent): void => {
      prevented.push(event.defaultPrevented);
    };
    document.addEventListener("keydown", listen, true);
    await user.keyboard("{Escape}");
    document.removeEventListener("keydown", listen, true);
    expect(prevented).toEqual([true]);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("only lets a row be turned off when nothing more can be added", async () => {
    const user = renderList(
      {
        section: {
          group: "label",
          options: [option("on", {}), option("off", {})],
          canAdd: false,
          note: "Up to 50 can be selected.",
        },
        initiallySelected: ["on"],
        onLeave: () => undefined,
      },
      null,
    );
    screen.getByText("Up to 50 can be selected.");

    await user.click(row("off"));
    await user.keyboard("{ArrowUp}{Enter}");
    expect(ticked()).toEqual(["on"]);

    await user.click(row("on"));
    expect(ticked()).toEqual([]);
  });

  it("finds folders by path and by computer, naming the computer once", async () => {
    const user = renderList(
      {
        section: {
          group: "folder",
          options: [
            option("a", { label: "/work/api", detail: "Studio Mac" }),
            option("b", {
              label: "/work/web (Linux box)",
              detail: "Linux box",
            }),
          ],
        },
        initiallySelected: [],
        onLeave: () => undefined,
      },
      null,
    );
    const search = screen.getByRole("combobox");

    await user.type(search, "api");
    expect(rows()).toEqual(["/work/apiStudio Mac"]);
    await user.clear(search);
    await user.type(search, "studio");
    expect(rows()).toEqual(["/work/apiStudio Mac"]);
    await user.clear(search);
    await user.type(search, "linux");
    expect(rows()).toEqual(["/work/web (Linux box)"]);
  });

  it("leaves for the manage-labels dialog, and offers none without organization", async () => {
    const section = { group: "label", options: [option("bug", {})] } as const;
    const onLeave = vi.fn();
    const openDialog = vi.fn();
    const user = renderList(
      { section, initiallySelected: [], onLeave },
      { ...organizationContextOf(undefined), openDialog },
    );

    await user.click(screen.getByRole("button", { name: "Manage labels" }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(openDialog).toHaveBeenCalledExactlyOnceWith({
      kind: "manage-labels",
    });

    cleanup();
    renderList({ section, initiallySelected: [], onLeave }, null);
    expect(screen.queryByRole("button", { name: "Manage labels" })).toBeNull();
  });

  it("says nothing matches and clears both the search and the type", async () => {
    const user = renderList(
      {
        section: { group: "host", options: COMPUTERS },
        initiallySelected: [],
        onLeave: () => undefined,
      },
      null,
    );
    const search = screen.getByRole<HTMLInputElement>("combobox");
    await user.click(screen.getByRole("button", { name: "Sandboxes" }));
    await user.type(search, "studio");
    expect(rows()).toEqual([]);
    screen.getByText("No computers match.");

    await user.click(
      screen.getByRole("button", { name: "Clear search and filters" }),
    );
    expect(rows()).toEqual(["studio-mac", "review-sandbox"]);
    expect(search.value).toBe("");
    expect(
      within(screen.getByRole("group", { name: "Filter by type" })).getByRole(
        "button",
        { pressed: true },
      ).textContent,
    ).toBe("All");
    expect(document.activeElement).toBe(search);
  });
});
