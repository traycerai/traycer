import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import type { HostChoice } from "@/components/settings/host-scope/host-choice-model";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { Button } from "@/components/ui/button";

function choice(
  overrides: Partial<HostChoice> & Pick<HostChoice, "hostId" | "name">,
): HostChoice {
  return {
    kind: "computer",
    ownerKey: "personal",
    ownerLabel: "Personal",
    ready: true,
    offline: false,
    local: false,
    inTask: false,
    disabled: false,
    immediate: false,
    detail: null,
    consequence: null,
    wakeTermsKey: null,
    ...overrides,
  };
}

function renderList(
  choices: readonly HostChoice[],
  selectedId: string | null,
  renderRow: ((row: HostChoice) => ReactNode) | null,
  footer: ReactNode,
) {
  const onChoose = vi.fn();
  const onDismiss = vi.fn();
  const element = (nextChoices: readonly HostChoice[]) => (
    <HostChoiceList
      choices={nextChoices}
      selectedId={selectedId}
      recentIds={[]}
      heading="Choose a host"
      alwaysShowSearch
      onChoose={onChoose}
      onDismiss={onDismiss}
      renderRow={renderRow}
      footer={footer}
    />
  );
  const view = render(element(choices));
  return {
    ...view,
    onChoose,
    onDismiss,
    rerenderChoices: (nextChoices: readonly HostChoice[]) =>
      view.rerender(element(nextChoices)),
  };
}

function row(id: string): HTMLElement {
  return screen.getByTestId(`settings-host-switcher-option-${id}`);
}

function displayedHostIds(): string[] {
  return screen
    .getAllByRole("option")
    .map(
      (option) =>
        option
          .getAttribute("data-testid")
          ?.replace("settings-host-switcher-option-", "") ?? "",
    );
}

afterEach(cleanup);

describe("HostChoiceList", () => {
  it("requires a unique safe result or deliberate keyboard movement, preserves collisions and disabled exact matches", () => {
    const { onChoose } = renderList(
      [
        choice({
          hostId: "linux",
          name: "Linux",
          disabled: true,
          detail: "Frozen",
        }),
        choice({ hostId: "linux-runner", name: "Linux runner" }),
        choice({ hostId: "air", name: "Air" }),
      ],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "Linux" } });
    expect(row("linux").getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
    expect(screen.getByText(/Choose a host with ↑ or ↓/)).toBeTruthy();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("linux-runner");
  });

  it("does not let bare Enter choose between same-named owners; owner and type filters survive search and clearing", () => {
    const { onChoose } = renderList(
      [
        choice({
          hostId: "personal-copy",
          name: "API smoke test",
          kind: "sandbox",
          ownerKey: "user:u1",
          ownerLabel: "Personal",
        }),
        choice({
          hostId: "team-copy",
          name: "API smoke test",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
        choice({
          hostId: "linux",
          name: "Linux",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
        choice({
          hostId: "team-extra-a",
          name: "Build A",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
        choice({
          hostId: "team-extra-b",
          name: "Build B",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
      ],
      null,
      null,
      null,
    );
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    fireEvent.click(screen.getByRole("button", { name: "Sandboxes" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Filter by owner" }));
    fireEvent.click(screen.getByRole("option", { name: "testteam" }));
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "API smoke test" } });
    expect(
      screen.queryByTestId("settings-host-switcher-option-personal-copy"),
    ).not.toBeTruthy();
    expect(
      screen.getByRole("option", { name: /API smoke test testteam/ }),
    ).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("team-copy");
    fireEvent.change(input, { target: { value: "" } });
    expect(
      screen.queryByTestId("settings-host-switcher-option-personal-copy"),
    ).not.toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Sandboxes" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("combobox", { name: "Filter by owner" }));
    fireEvent.click(screen.getByRole("option", { name: "All owners" }));
    fireEvent.change(input, { target: { value: "API smoke test" } });
    expect(
      screen.getAllByRole("option", { name: /API smoke test/ }),
    ).toHaveLength(2);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledTimes(1);
  });

  it("keeps selected identity separate from the highlighted row, and leaves Browse and footer reachable", () => {
    const onManage = vi.fn();
    const { onChoose } = renderList(
      [
        choice({ hostId: "selected", name: "Selected", local: true }),
        choice({ hostId: "other", name: "A Other" }),
        ...["c", "d", "e"].map((id) =>
          choice({ hostId: id, name: `Host ${id}` }),
        ),
      ],
      "selected",
      (item) => (
        <span data-testid={`custom-${item.hostId}`}>{item.name} custom</span>
      ),
      <Button type="button" onClick={onManage}>
        Manage hosts
      </Button>,
    );
    expect(
      screen
        .getByRole("option", { name: /Selected custom/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(row("other").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /Browse all hosts/ }));
    fireEvent.click(screen.getByRole("button", { name: "Manage hosts" }));
    expect(onManage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to shortlist" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search hosts" }), {
      key: "ArrowDown",
    });
    expect(row("other").getAttribute("aria-selected")).toBe("false");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search hosts" }), {
      key: "Enter",
    });
    expect(onChoose).toHaveBeenCalledWith("other");
  });

  it("invalidates a keyboard gesture when its ID, eligibility, or wake terms change and accepts a fresh gesture", () => {
    const initial = choice({
      hostId: "sandbox",
      name: "Sandbox",
      kind: "sandbox",
      immediate: false,
      wakeTermsKey: "awake",
    });
    const { onChoose, rerenderChoices } = renderList(
      [initial],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    rerenderChoices([
      { ...initial, hostId: "replacement", name: "Replacement" },
    ]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "ArrowDown" },
    );
    rerenderChoices([{ ...initial, disabled: true }]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).not.toHaveBeenCalled();

    rerenderChoices([{ ...initial, wakeTermsKey: "new-price-or-wake" }]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "ArrowDown" },
    );
    rerenderChoices([{ ...initial, wakeTermsKey: "changed-again" }]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "ArrowDown" },
    );
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).toHaveBeenCalledWith("sandbox");
  });

  it("invalidates pointer-down after eligibility or wake-term refresh and permits a new pointer gesture", () => {
    const initial = choice({
      hostId: "sandbox",
      name: "Sandbox",
      kind: "sandbox",
      wakeTermsKey: "old",
    });
    const { onChoose, rerenderChoices } = renderList(
      [initial],
      null,
      null,
      null,
    );
    fireEvent.pointerDown(row("sandbox"), { pointerId: 1 });
    const replacement = {
      ...initial,
      hostId: "replacement",
      name: "Replacement",
    };
    rerenderChoices([replacement]);
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.pointerDown(row("replacement"), { pointerId: 2 });
    rerenderChoices([{ ...replacement, disabled: true }]);
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.pointerDown(row("replacement"), { pointerId: 3 });
    rerenderChoices([{ ...replacement, wakeTermsKey: "new" }]);
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.pointerDown(row("replacement"), { pointerId: 4 });
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).toHaveBeenCalledWith("replacement");
  });

  it("blocks bare Enter for the sole billable result and ignores Enter used to confirm IME composition", () => {
    const { onChoose } = renderList(
      [
        choice({
          hostId: "linux-sandbox",
          name: "Linux sandbox",
          kind: "sandbox",
          ready: false,
          sleeping: true,
          immediate: true,
          consequence: "Selecting may wake this sandbox at $0.04/hour.",
        }),
        choice({ hostId: "air", name: "Air" }),
      ],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "Linux" } });
    expect(row("linux-sandbox").textContent).toContain("$0.04/hour");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("linux-sandbox");
  });

  it("does not let a refreshed sole match replace the result the person typed", () => {
    const original = choice({ hostId: "linux-original", name: "Linux" });
    const replacement = choice({ hostId: "linux-replacement", name: "Linux" });
    const { onChoose, rerenderChoices } = renderList(
      [original, choice({ hostId: "air", name: "Air" })],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "Linux" } });
    rerenderChoices([replacement, choice({ hostId: "air", name: "Air" })]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("linux-replacement");
  });

  it("pins refreshed rows in their opening order, removes revoked hosts, then ranks fresh data on reopen", () => {
    const alpha = choice({ hostId: "a", name: "Alpha" });
    const beta = choice({ hostId: "b", name: "Beta" });
    const charlie = choice({ hostId: "c", name: "Charlie" });
    const delta = choice({ hostId: "d", name: "Delta" });
    const echo = choice({ hostId: "e", name: "Echo" });
    const opening = [alpha, beta, charlie, delta, echo];
    const refreshed = [
      {
        ...alpha,
        ready: false,
        disabled: true,
        offline: true,
        detail: "Offline after refresh",
      },
      { ...beta, name: "Zulu" },
      charlie,
      delta,
      echo,
    ];
    function LivePicker() {
      const [open, setOpen] = useState(false);
      const [choices, setChoices] = useState(opening);
      const [selectedId, setSelectedId] = useState<string | null>(null);
      return (
        <>
          <PickerPopover open={open} onOpenChange={setOpen}>
            <PickerPopoverTrigger asChild>
              <Button>Open hosts</Button>
            </PickerPopoverTrigger>
            <PickerPopoverContent sheetTitle="Choose a host" layout="bare">
              <HostChoiceList
                choices={choices}
                selectedId={selectedId}
                recentIds={[]}
                heading="Choose a host"
                alwaysShowSearch
                onChoose={setSelectedId}
                onDismiss={() => setOpen(false)}
                renderRow={null}
                footer={null}
              />
            </PickerPopoverContent>
          </PickerPopover>
          <Button type="button" onClick={() => setChoices(refreshed)}>
            Refresh roster
          </Button>
          <Button
            type="button"
            onClick={() =>
              setChoices((current) =>
                current.filter((host) => host.hostId !== "a"),
              )
            }
          >
            Revoke Alpha
          </Button>
        </>
      );
    }
    render(<LivePicker />);
    fireEvent.click(screen.getByRole("button", { name: "Open hosts" }));
    expect(displayedHostIds()).toEqual(["a", "b", "c", "d"]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh roster" }));
    expect(displayedHostIds()).toEqual(["a", "b", "c", "d"]);
    expect(row("a").getAttribute("aria-disabled")).toBe("true");
    expect(row("a").textContent).toContain("Offline after refresh");
    fireEvent.click(screen.getByRole("button", { name: "Revoke Alpha" }));
    expect(displayedHostIds()).toEqual(["b", "c", "d", "e"]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Escape" },
    );
    fireEvent.click(screen.getByRole("button", { name: "Open hosts" }));
    expect(displayedHostIds()).toEqual(["c", "d", "e", "b"]);
  });

  it("Escape returns from search before dismissing, and the real Popover stays open on the first Escape", () => {
    const onChoose = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <PickerPopover open={open} onOpenChange={setOpen}>
          <PickerPopoverTrigger asChild>
            <Button>Open hosts</Button>
          </PickerPopoverTrigger>
          <PickerPopoverContent sheetTitle="Choose a host" layout="bare">
            <HostChoiceList
              choices={[choice({ hostId: "air", name: "Air" })]}
              selectedId={null}
              recentIds={[]}
              heading="Choose a host"
              alwaysShowSearch
              onChoose={onChoose}
              onDismiss={() => setOpen(false)}
              renderRow={null}
              footer={null}
            />
          </PickerPopoverContent>
        </PickerPopover>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open hosts" }));
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "air" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    const trigger = screen.getByRole("button", { name: "Open hosts" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
});
