import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import {
  TaskListEnvironmentSwitcher,
  type EnvironmentSwitcherForm,
} from "../task-list-environment-switcher";
import { taskListEnvironments } from "../task-list-grouping";
import { PERSONAL, TEAM, world } from "./task-list-sections-world";

/**
 * The switcher's three forms, drawn from the ticked environments: the boxed
 * control with the layers icon, the quiet text label, and the icon alone.
 */

const queryClient = new QueryClient();
const ROW_REF = createRef<HTMLDivElement>();

vi.mock("../use-task-list-environments", () => ({
  useTaskListEnvironments: () => world.environments,
  useTaskListEnvironmentsRead: () => ({
    environments: world.environments,
    answered: true,
  }),
}));

function Switcher(props: { readonly form: EnvironmentSwitcherForm }) {
  return (
    <QueryClientProvider client={queryClient}>
      <TaskListEnvironmentSwitcher rowRef={ROW_REF} form={props.form} />
    </QueryClientProvider>
  );
}

function switcher(): HTMLElement {
  return screen.getByTestId("task-list-environment-switcher");
}

/** Four environments, of which the first three are ticked: "some". */
function tickSome(): void {
  world.environments = taskListEnvironments(
    [PERSONAL, TEAM],
    [
      { hostId: "host-a", label: "Ada's Mac" },
      { hostId: "host-b", label: "Build box" },
    ],
  );
  useSideTabStripStore.setState({
    excludedEnvironmentIds: [world.environments[3]?.id ?? ""],
  });
}

beforeEach(() => {
  world.environments = taskListEnvironments([PERSONAL, TEAM], []);
  useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("the environment switcher's forms", () => {
  it("draws the boxed form with the layers icon and the label", () => {
    render(<Switcher form="boxed" />);

    expect(switcher().getAttribute("data-form")).toBe("boxed");
    expect(switcher().textContent).toBe("All");
    expect(switcher().querySelectorAll("svg")).toHaveLength(2);
  });

  it("draws the text form as the label and a chevron, with no layers icon", () => {
    tickSome();
    render(<Switcher form="text" />);

    expect(switcher().textContent).toBe("3");
    expect(switcher().querySelectorAll("svg")).toHaveLength(1);
  });

  it("draws the icon form with no label for All or one, and the bare count for some", () => {
    const { rerender } = render(<Switcher form="icon" />);
    expect(switcher().textContent).toBe("");
    expect(switcher().querySelectorAll("svg")).toHaveLength(1);

    useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] });
    rerender(<Switcher form="icon" />);
    expect(switcher().textContent).toBe("");

    tickSome();
    rerender(<Switcher form="icon" />);
    expect(switcher().textContent).toBe("3");
    expect(switcher().querySelector("[data-switcher-count]")).not.toBeNull();
  });

  it.each([
    { name: "All", arrange: () => undefined, label: "Environments: All" },
    {
      name: "one",
      arrange: () =>
        useSideTabStripStore.setState({ excludedEnvironmentIds: ["personal"] }),
      label: "Environments: acme",
    },
    { name: "some", arrange: tickSome, label: "Environments: 3 environments" },
  ])(
    "names itself $label in the icon form when $name are ticked",
    ({ arrange, label }) => {
      arrange();
      render(<Switcher form="icon" />);

      expect(switcher().getAttribute("aria-label")).toBe(label);
    },
  );

  it("says the count in full in its tooltip", async () => {
    tickSome();
    render(<Switcher form="text" />);

    fireEvent.focus(switcher());

    expect(await screen.findAllByText("3 environments")).not.toHaveLength(0);
  });

  it("keeps the same button, and its focus, when the form changes", () => {
    const { rerender } = render(<Switcher form="text" />);
    const button = switcher();
    button.focus();

    rerender(<Switcher form="icon" />);

    expect(switcher()).toBe(button);
    expect(button.getAttribute("data-form")).toBe("icon");
    expect(document.activeElement).toBe(button);
  });
});
