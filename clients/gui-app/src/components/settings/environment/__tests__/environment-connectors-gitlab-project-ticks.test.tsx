import { json } from "./environment-connectors-github-test-support";
import { fireEvent, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  EVERY,
  HANDLE,
  NONE_IN_USE,
  ONLY,
  SAVE,
  box,
  button,
  choicesNamed,
  choicesOf,
  dialog,
  group,
  openDialog,
  picked,
  radio,
  rows,
  saves,
  tick,
  ticked,
  type,
} from "./environment-connectors-gitlab-projects-support";

/** Three projects, two of them in a group that holds 12. */
const GROUPED = {
  ...choicesNamed(["acme/web", "acme/payments/api", "acme/payments/cli"]),
  projects: [
    { id: "1", name: "acme/web", selected: true },
    { id: "2", name: "acme/payments/api", selected: false },
    { id: "3", name: "acme/payments/cli", selected: false },
  ],
  groups: [group(1, "acme/payments", 12, false)],
};

describe("the GitLab projects window", () => {
  it("opens on 'Only these' with the projects that are on ticked", async () => {
    await openDialog(choicesOf(3, [2]));

    expect(radio(ONLY).getAttribute("aria-checked")).toBe("true");
    expect(ticked()).toEqual(["acme/app-2"]);
  });

  it("shows no list while all projects are on, and the ticks under 'Only these'", async () => {
    await openDialog({ ...choicesOf(2, [1]), all: true });
    expect(radio(EVERY).getAttribute("aria-checked")).toBe("true");
    expect(rows()).toEqual([]);
    expect(within(dialog()).queryByRole("searchbox")).toBeNull();

    fireEvent.click(radio(ONLY));

    expect(ticked()).toEqual(["acme/app-1"]);
  });

  it("keeps the ticks while the choice goes to all projects and back", async () => {
    await openDialog(choicesOf(3, [1]));
    tick("acme/app-3");

    fireEvent.click(radio(EVERY));
    fireEvent.click(radio(ONLY));

    expect(ticked()).toEqual(["acme/app-1", "acme/app-3"]);
  });

  it("filters the names as they are typed and keeps a tick the filter hides", async () => {
    await openDialog(choicesOf(11, []));
    tick("acme/app-2");

    type(" APP-1");
    expect(rows()).toEqual(["acme/app-1", "acme/app-10", "acme/app-11"]);
    type("");

    expect(ticked()).toEqual(["acme/app-2"]);
  });

  it.each([
    { list: "a complete list", more: false, placeholder: "Search 3 projects" },
    { list: "a partial list", more: true, placeholder: "Search projects" },
  ])("has a search box on $list", async ({ more, placeholder }) => {
    await openDialog({ ...choicesOf(3, []), more });

    expect(
      within(dialog()).getByRole("searchbox").getAttribute("placeholder"),
    ).toBe(placeholder);
  });

  it("says that search finds the projects a partial list leaves out", async () => {
    await openDialog({ ...choicesOf(2, []), more: true });
    const note = "Your 2 most recent projects. Search finds the rest.";
    expect(within(dialog()).getByText(note)).toBeTruthy();

    type("app");

    expect(within(dialog()).queryByText(note)).toBeNull();
  });

  it("says who maintains nothing when GitLab lists no project", async () => {
    await openDialog(choicesOf(0, []));

    expect(
      within(dialog()).getByText(
        "sam-acme isn’t a Maintainer of any project yet",
      ),
    ).toBeTruthy();
  });

  it("says whose projects are here when no name matches", async () => {
    await openDialog(choicesOf(2, []));

    type("zeta");

    expect(
      within(dialog()).getByText(
        "No match. Only projects sam-acme maintains are here",
      ),
    ).toBeTruthy();
  });

  it.each([
    { chosen: [] as string[], label: "Choose a project", disabled: true },
    { chosen: ["acme/app-1"], label: "Save 1 project", disabled: false },
    {
      chosen: ["acme/app-1", "acme/app-2"],
      label: "Save 2 projects",
      disabled: false,
    },
  ])(
    "has the button '$label' for $chosen.length ticked",
    async ({ chosen, label, disabled }) => {
      await openDialog(choicesOf(2, []));
      chosen.forEach(tick);

      expect(button(label)).toHaveProperty("disabled", disabled);
    },
  );

  it("says just Save while all projects are on", async () => {
    await openDialog({ ...choicesOf(2, []), all: true });

    expect(button("Save")).toHaveProperty("disabled", false);
  });
});

describe("a group in the GitLab projects window", () => {
  it("stands above the projects with how many it holds", async () => {
    await openDialog(GROUPED);

    expect(rows()).toEqual([
      "acme/paymentsGroup · 12 projects",
      "acme/web",
      "acme/payments/api",
      "acme/payments/cli",
    ]);
  });

  it("ticks its projects, which can't be pressed, and counts them once", async () => {
    await openDialog(GROUPED);

    tick("acme/payments");

    expect(ticked()).toEqual([
      "acme/payments",
      "acme/web",
      "acme/payments/api",
      "acme/payments/cli",
    ]);
    for (const name of ["acme/payments/api", "acme/payments/cli"])
      expect(box(name)).toHaveProperty("disabled", true);
    expect(box("acme/web")).toHaveProperty("disabled", false);
    expect(button("Save 13 projects")).toBeTruthy();
  });

  it("is saved by its id, without the projects it holds", async () => {
    const { harness } = await openDialog(GROUPED);
    harness.cloudResponses.set(SAVE, () =>
      json(200, { all: false, count: 13 }),
    );
    tick("acme/payments/api");
    tick("acme/payments");

    fireEvent.click(button("Save 13 projects"));

    await waitFor(() =>
      expect(saves(harness)).toEqual([picked(["1"], ["1"], NONE_IN_USE)]),
    );
  });

  it("is not offered by an older server, whose save names projects alone", async () => {
    const { harness } = await openDialog({
      handle: HANDLE,
      all: false,
      more: false,
      projects: choicesOf(2, [1]).projects,
    });
    harness.cloudResponses.set(SAVE, () => json(200, { all: false, count: 1 }));
    expect(rows()).toEqual(["acme/app-1", "acme/app-2"]);

    fireEvent.click(button("Save 1 project"));

    await waitFor(() =>
      expect(saves(harness)).toEqual([
        {
          handle: HANDLE,
          projects: { mode: "picked", ids: ["1"] },
          agreed: NONE_IN_USE,
        },
      ]),
    );
  });

  it.each([
    {
      view: "the whole list",
      search: "",
      on: [
        "acme/payments",
        "acme/web",
        "acme/payments/api",
        "acme/payments/cli",
      ],
      left: ["acme/web"],
    },
    {
      view: "a search that shows it",
      search: "payments",
      on: ["acme/payments", "acme/payments/api", "acme/payments/cli"],
      left: [],
    },
  ])(
    "takes its projects off with it, in $view",
    async ({ search, on, left }) => {
      const { harness } = await openDialog({
        ...GROUPED,
        projects: GROUPED.projects.map((project) => ({
          ...project,
          selected: true,
        })),
        groups: [group(1, "acme/payments", 2, true)],
      });
      harness.cloudResponses.set(SAVE, () =>
        json(200, { all: false, count: 1 }),
      );
      type(search);
      expect(ticked()).toEqual(on);

      tick("acme/payments");

      expect(ticked()).toEqual(left);
      tick("acme/payments/api");
      expect(ticked()).toEqual([...left, "acme/payments/api"]);
      tick("acme/payments/api");
      expect(ticked()).toEqual(left);

      fireEvent.click(button("Save 1 project"));

      await waitFor(() =>
        expect(saves(harness)).toEqual([picked(["1"], [], NONE_IN_USE)]),
      );
    },
  );
});
