import { afterEach, describe, expect, it, vi } from "vitest";
import { useMemo, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  readNotedDetailHostId,
  useHostsPageStore,
} from "@/stores/settings/hosts-page-store";

function renderButton(node: ReactNode): void {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function Harness(props: {
  readonly save: () => Promise<boolean>;
  readonly selectHost: (hostId: string) => void;
}): ReactNode {
  const navigation = useMemo<HostsListNavigation>(
    () => ({
      currentHostId: "host-a",
      readCurrentHostId: readNotedDetailHostId,
      readNextHostId: () => "host-b",
      hostLabel: (hostId) => hostId,
      selectHost: props.selectHost,
      registerAdvance: () => () => undefined,
    }),
    [props.selectHost],
  );
  return (
    <HostsListNavigationContext.Provider value={navigation}>
      <SaveAndNextButton
        hasField={() => true}
        disabled={false}
        save={props.save}
      />
    </HostsListNavigationContext.Provider>
  );
}

describe("Save and next", () => {
  afterEach(() => {
    cleanup();
    useHostsPageStore.getState().reset();
  });

  it("sends one save when pressed twice before the first settles", async () => {
    useHostsPageStore.getState().noteDetailHost("host-a");
    let resolveSave: (saved: boolean) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const selectHost = vi.fn((hostId: string) => {
      useHostsPageStore.getState().noteDetailHost(hostId);
    });
    renderButton(<Harness save={save} selectHost={selectHost} />);
    const button = screen.getByTestId("hosts-save-and-next");
    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
        await Promise.resolve();
      });
      await act(async () => {
        resolveSave(true);
        await Promise.resolve();
      });
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(selectHost).toHaveBeenCalledTimes(1);
    expect(selectHost).toHaveBeenCalledWith("host-b");
  });

  it("does not advance when another host was chosen while the save ran", async () => {
    useHostsPageStore.getState().noteDetailHost("host-a");
    let resolveSave: (saved: boolean) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const selectHost = vi.fn();
    renderButton(<Harness save={save} selectHost={selectHost} />);
    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(screen.getByTestId("hosts-save-and-next"));
        await Promise.resolve();
      });
      useHostsPageStore.getState().noteDetailHost("host-c");
      await act(async () => {
        resolveSave(true);
        await Promise.resolve();
      });
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(selectHost).not.toHaveBeenCalled();
  });
});
