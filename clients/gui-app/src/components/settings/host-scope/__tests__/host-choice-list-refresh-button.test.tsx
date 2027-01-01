import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import { HostPickerRefreshControl } from "@/components/settings/host-scope/host-refresh-buttons";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import type { HostChoice } from "@/components/settings/host-scope/host-choice-model";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { Button } from "@/components/ui/button";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

const sources = vi.hoisted<{ binding: unknown }>(() => ({ binding: null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));

function choice(hostId: string, name: string): HostChoice {
  return {
    hostId,
    name,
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
  };
}

const CHOICES = [choice("alpha", "Alpha"), choice("beta", "Beta")];

function bindHostRuntime(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "Viewer" },
  });
  const fake = createFakeSandboxBinding();
  fake.auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [] },
  });
  sources.binding = {
    ...fake,
    auth: {
      ...fake.auth,
      currentAuthEra: (): AuthEra => ({
        identity: "viewer",
        credentialGeneration: 1,
      }),
      fetchRegisteredHosts: (): Promise<HostListResponse> =>
        Promise.resolve({ hosts: [] }),
    },
    directory: {
      refresh: () => Promise.resolve([]),
      isRefreshing: () => false,
      onRefreshStateChange: () => ({ dispose: () => undefined }),
    },
  };
}

function Harness(props: {
  readonly onChoose: (hostId: string) => void;
  readonly heading: string;
  readonly alwaysShowSearch: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <PickerPopover open={open} onOpenChange={setOpen}>
        <PickerPopoverTrigger asChild>
          <Button type="button">Open picker</Button>
        </PickerPopoverTrigger>
        <PickerPopoverContent sheetTitle="Choose a host" layout="bare">
          <HostChoiceList
            choices={CHOICES}
            selectedId={null}
            recentIds={[]}
            heading={props.heading}
            alwaysShowSearch={props.alwaysShowSearch}
            onChoose={props.onChoose}
            onDismiss={() => setOpen(false)}
            renderRow={null}
            footer={null}
            refreshControl={<HostPickerRefreshControl />}
          />
        </PickerPopoverContent>
      </PickerPopover>
    </QueryClientProvider>
  );
}

function openPicker(onChoose: (hostId: string) => void) {
  render(
    <Harness onChoose={onChoose} heading="Choose a host" alwaysShowSearch />,
  );
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Open picker" }));
  });
}

afterEach(() => {
  cleanup();
  sources.binding = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("the host picker's refresh button", () => {
  it("opens with focus on the search field, after which ArrowDown and Enter choose a host", () => {
    bindHostRuntime();
    const onChoose = vi.fn();
    openPicker(onChoose);
    const search = screen.getByRole("combobox", { name: "Search hosts" });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledTimes(1);
  });

  it("comes after the search field and the results in the document", () => {
    bindHostRuntime();
    openPicker(vi.fn());
    const search = screen.getByRole("combobox", { name: "Search hosts" });
    const refresh = screen.getByRole("button", { name: "Refresh hosts" });
    const option = screen.getAllByRole("option")[0];
    expect(
      search.compareDocumentPosition(refresh) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      option.compareDocumentPosition(refresh) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ["a heading and a search field", "Choose a host", true],
    ["a heading and no search field", "Choose a host", false],
    ["no heading", "", true],
  ] as const)("shows beside %s", (_name, heading, alwaysShowSearch) => {
    bindHostRuntime();
    render(
      <Harness
        onChoose={vi.fn()}
        heading={heading}
        alwaysShowSearch={alwaysShowSearch}
      />,
    );
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Open picker" }));
    });
    expect(
      screen.getAllByRole("button", { name: "Refresh hosts" }),
    ).toHaveLength(1);
  });

  it("sits with Close at the header's end, apart from the heading and the search field", () => {
    bindHostRuntime();
    openPicker(vi.fn());
    const refresh = screen.getByRole("button", { name: "Refresh hosts" });
    const close = screen.getByRole("button", { name: "Close picker" });
    const heading = screen.getByRole("heading", { name: "Choose a host" });
    const search = screen.getByRole("combobox", { name: "Search hosts" });
    const controls = refresh.closest('[data-slot="host-choice-end-controls"]');
    expect(controls?.contains(close)).toBe(true);
    expect(controls?.contains(heading)).toBe(false);
    expect(controls?.contains(search)).toBe(false);
  });

  it.each([true, false])(
    "has a row of its own in a headerless picker, apart from the search field and the rows (search %s)",
    (alwaysShowSearch) => {
      bindHostRuntime();
      render(
        <Harness
          onChoose={vi.fn()}
          heading=""
          alwaysShowSearch={alwaysShowSearch}
        />,
      );
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Open picker" }));
      });
      const refresh = screen.getByRole("button", { name: "Refresh hosts" });
      const slot = refresh.closest('[data-slot="host-choice-refresh"]');
      expect(slot).not.toBeNull();
      for (const other of [
        ...screen.queryAllByRole("combobox"),
        ...screen.getAllByRole("option"),
      ]) {
        expect(slot?.contains(other)).toBe(false);
      }
    },
  );

  it("draws no refresh button without a host runtime", () => {
    openPicker(vi.fn());
    expect(screen.queryByRole("button", { name: "Refresh hosts" })).toBeNull();
  });
});
