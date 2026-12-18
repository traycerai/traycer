import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import { hostChoice } from "@/components/settings/host-scope/host-choice-model";
import { HostChoiceSelect } from "@/components/settings/host-scope/host-choice-select";
import {
  hostScopeOptionFixture,
  teamComputerOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { usePrimaryActionShortcut } from "@/hooks/use-primary-action-shortcut";

afterEach(cleanup);

it("contains Ctrl+Enter in host search and Cmd+Enter in the portalled owner filter", () => {
  const submit = vi.fn();
  renderHook(() => usePrimaryActionShortcut(true, submit));
  const choices = [
    hostScopeOptionFixture({ hostId: "personal" }),
    teamComputerOptionFixture("team", false),
  ].map((host) =>
    hostChoice(host, {
      inTask: false,
      disabled: false,
      immediate: false,
      consequence: null,
    }),
  );
  const picker = render(
    <HostChoiceSelect
      open
      onOpenChange={vi.fn()}
      label="Personal"
      ariaLabel="Host"
      className=""
    >
      <HostChoiceList
        choices={choices}
        selectedId="personal"
        recentIds={[]}
        heading="Choose a host"
        alwaysShowSearch
        onChoose={vi.fn()}
        onDismiss={vi.fn()}
        renderRow={null}
        footer={null}
        refreshControl={null}
      />
    </HostChoiceSelect>,
  );
  const search = screen.getByRole("combobox", { name: "Search hosts" });
  fireEvent.change(search, { target: { value: "team" } });
  expect(fireEvent.keyDown(search, { key: "Enter", ctrlKey: true })).toBe(
    false,
  );
  fireEvent.click(screen.getByRole("combobox", { name: "Filter by owner" }));
  const owner = screen.getByRole("option", { name: "Alpha" });
  expect(fireEvent.keyDown(owner, { key: "Enter", metaKey: true })).toBe(false);
  expect(submit).not.toHaveBeenCalled();

  picker.unmount();
  fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
  expect(submit).toHaveBeenCalledTimes(1);
});
