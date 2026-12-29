import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { EpicIndexLocalObjectRef } from "@traycer/protocol/host/epic/index-subscribe";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { FileArtifactVersionPicker } from "@/components/epic-canvas/renderers/file-artifact-version-picker";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useEpicFileArtifactVersion } from "@/hooks/epic/use-epic-file-artifact-version";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  ALPHA,
  BETA,
  GAMMA,
  HOST_ID,
  fileVersion,
  openVersionMenu,
  tileRef,
  versionTileHarness,
} from "./artifact-version-tile-harness";

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));

const harness = versionTileHarness(mocks);

beforeEach(harness.prepare);
afterEach(harness.reset);

const NODE = tileRef("file");

function useLiveFile(live: EpicIndexLocalObjectRef) {
  return useEpicFileArtifactVersion({
    epicId: "epic-1",
    node: NODE,
    file: true,
    live,
  });
}

function MenuView(props: { readonly live: EpicIndexLocalObjectRef }) {
  return <FileArtifactVersionPicker version={useLiveFile(props.live)} />;
}

/** A second reader of the same live file; it draws no menu. */
function Reader(props: { readonly live: EpicIndexLocalObjectRef }) {
  useLiveFile(props.live);
  return null;
}

describe("a file version menu left on an older page", () => {
  it("names the landed version as Latest once another view has read the newest page", async () => {
    const v1 = fileVersion(1, ALPHA);
    const v2 = fileVersion(2, BETA);
    const v3 = fileVersion(3, GAMMA);
    let landed = false;
    const { fileListRequests } = harness.startFileHost((before) => {
      const currentVersionNumber = landed ? 3 : 2;
      if (before !== undefined)
        return { versions: [v1], nextCursor: null, currentVersionNumber };
      return {
        versions: landed ? [v3, v2] : [v2],
        nextCursor: v2.id,
        currentVersionNumber,
      };
    });
    const queryClient = createAppQueryClient();
    // Its own store, so mounting the reader renders nothing else again.
    const reader = createStore<{
      readonly live: EpicIndexLocalObjectRef | null;
    }>(() => ({ live: null }));
    function ReaderSlot() {
      const live = useStore(reader, (state) => state.live);
      return live === null ? null : <Reader live={live} />;
    }
    const tree = (live: EpicIndexLocalObjectRef) => (
      <EpicSessionContext.Provider value={harness.handle()}>
        <QueryClientProvider client={queryClient}>
          <EpicViewTabContext.Provider value="view-tab-1">
            <TabHostContext.Provider value={HOST_ID}>
              <MenuView live={live} />
              <ReaderSlot />
            </TabHostContext.Provider>
          </EpicViewTabContext.Provider>
        </QueryClientProvider>
      </EpicSessionContext.Provider>
    );
    const view = render(tree({ ...BETA, status: "published" }));
    const user = userEvent.setup();
    const settled = () =>
      waitFor(() => expect(queryClient.isFetching()).toBe(0));

    await openVersionMenu(user);
    await screen.findByRole("menuitemradio", { name: /Version 2 · Latest/ });
    await user.click(screen.getByRole("menuitem", { name: "Older versions" }));
    await screen.findByRole("menuitemradio", { name: /Version 1/ });
    await settled();
    const menu = screen.getByRole("menu");

    landed = true;
    fileListRequests.length = 0;
    const live: EpicIndexLocalObjectRef = { ...GAMMA, status: "published" };
    view.rerender(tree(live));
    await waitFor(() =>
      expect(fileListRequests.map((request) => request.before)).toEqual([
        v2.id,
      ]),
    );
    await settled();
    await screen.findByRole("menuitemradio", { name: /Version 1/ });
    // The older page's number alone does not say which bytes it names.
    expect(
      screen.queryByRole("menuitemradio", { name: /Version 3/ }),
    ).toBeNull();

    act(() => reader.setState({ live }));
    await waitFor(() =>
      expect(fileListRequests.map((request) => request.before)).toEqual([
        v2.id,
        undefined,
      ]),
    );
    await settled();

    await screen.findByRole("menuitemradio", { name: /Version 3 · Latest/ });
    expect(screen.getByRole("menu")).toBe(menu);
    expect(
      screen.getByRole("menuitemradio", { name: /Version 1/ }),
    ).toBeTruthy();
    view.unmount();
    queryClient.clear();
  });
});
