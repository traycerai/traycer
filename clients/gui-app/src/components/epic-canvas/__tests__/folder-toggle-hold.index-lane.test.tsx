/**
 * A loose-file folder of the sidebar's tree and of the phone's list, toggled
 * while the task's index has lost its standing on a subscription that stays
 * open: nothing is sent until it stands again, and then only what is wanted.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import {
  loseStanding,
  regainStanding,
  renderArtifactsSection,
  resetArtifactsSectionStores,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { sentPlanSince } from "@/stores/epics/artifact-index/test-support/sent-plan";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";

vi.mock("@/hooks/files/use-file-save-host", () => ({
  useFileSaveHost: () => ({ saveFile: () => Promise.resolve(null) }),
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));

const EPIC_ID = "epic-folder-toggle-hold";
const TAB_ID = "tab-folder-toggle-hold";

let rig: IndexLaneRig;

/** The list stays drawn once its index was open, as the sheet does. */
function PhoneList(): ReactNode {
  const task = useMaybeOpenEpicHandle();
  const index = useArtifactIndexDisplaySession();
  const [indexed, setIndexed] = useState(false);
  if (!indexed && index !== null) setIndexed(true);
  if (task === null || !indexed) return null;
  return (
    <SwitcherArtifactsList
      epicId={EPIC_ID}
      tabId={TAB_ID}
      onClose={() => undefined}
    />
  );
}

interface Surface {
  readonly name: string;
  readonly draw: () => void;
  readonly folder: () => Promise<HTMLElement>;
}

const sidebar: Surface = {
  name: "the sidebar's tree",
  draw: () =>
    renderArtifactsSection({
      rig,
      epicId: EPIC_ID,
      tabId: TAB_ID,
      onTask: () => undefined,
    }),
  folder: () => screen.findByTestId("epic-sidebar-folder-docs"),
};
const phone: Surface = {
  name: "the phone's list",
  draw: () => {
    render(<PhoneList />, { wrapper: rig.Wrapper });
  },
  folder: () =>
    screen.findByRole("button", { name: /^(Expand|Collapse) docs$/ }),
};

/** The folder, once it may be toggled, pressed until it reads `expanded`. */
async function toggleTo(surface: Surface, expanded: boolean): Promise<void> {
  const folder = await surface.folder();
  await waitFor(() => expect(folder.hasAttribute("disabled")).toBe(false));
  fireEvent.click(folder);
  await waitFor(async () =>
    expect(
      (await surface.folder())
        .closest("[aria-expanded]")
        ?.getAttribute("aria-expanded"),
    ).toBe(String(expanded)),
  );
  await act(() => Promise.resolve());
}

async function withdrawStanding(): Promise<number> {
  await act(() => Promise.resolve());
  loseStanding(rig);
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
  expect(rig.lane.session.isOpen()).toBe(true);
  return rig.lane.session.sentFrames.length;
}

async function restoreStanding(): Promise<number> {
  const from = rig.lane.session.sentFrames.length;
  regainStanding(rig);
  await act(() => Promise.resolve());
  return from;
}

beforeEach(() => {
  resetArtifactsSectionStores(TAB_ID);
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  rig.lane.upsert([
    entryOf("x", { relativePath: "docs/x.md", title: "Loose x" }),
    entryOf("y", { relativePath: "docs/y.md", title: "Loose y" }),
  ]);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  useEpicSidebarExpansionStore.setState(
    useEpicSidebarExpansionStore.getInitialState(),
    true,
  );
});

describe.each([sidebar, phone])(
  "a folder of $name toggled while standing is withdrawn",
  (surface) => {
    it("sends nothing as a folder read before is expanded, collapsed and expanded again, then asks once for it", async () => {
      surface.draw();
      await toggleTo(surface, true);
      await screen.findByText("Loose x");
      await toggleTo(surface, false);
      const held = await withdrawStanding();

      await toggleTo(surface, true);
      expect(screen.getByText("Loose x")).toBeTruthy();
      await toggleTo(surface, false);
      await toggleTo(surface, true);

      expect(sentPlanSince(rig.lane.session, held)).toEqual([]);
      const returned = await restoreStanding();
      expect(sentPlanSince(rig.lane.session, returned)).toEqual([
        "watch folder docs of root",
      ]);
    });

    it("sends nothing as an expanded folder is collapsed, then stops watching it once", async () => {
      surface.draw();
      await toggleTo(surface, true);
      await screen.findByText("Loose x");
      const held = await withdrawStanding();

      await toggleTo(surface, false);

      expect(sentPlanSince(rig.lane.session, held)).toEqual([]);
      const returned = await restoreStanding();
      expect(sentPlanSince(rig.lane.session, returned)).toEqual([
        "unwatch folder docs of root",
      ]);
    });
  },
);
