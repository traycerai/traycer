import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { it, expect, onTestFinished, vi } from "vitest";
import {
  host,
  signInUserA,
  render,
  TRAYCER_PICK,
  NEW_STAGE,
  TYPED,
  SURFACE,
  toolbar,
} from "./landing-composer-stage-fixture";
import * as balances from "@/hooks/sandboxes/use-team-bundle-balances";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  cancelStagedSandboxByPerson,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { DraftSurfaceContext } from "@/providers/draft-surface-context";
import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

const route = vi.hoisted(() => ({ search: {} as Record<string, boolean> }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: typeof route }) => unknown;
  }) => select({ location: route }),
}));
vi.mock("@/components/home/home-hero", () => ({ HomeHero: () => null }));
vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => null,
}));
vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => null,
}));
vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskLandingGuide: () => null,
}));
vi.mock("@/stores/tabs/kinds/epic", async (original) => ({
  ...(await original<typeof import("@/stores/tabs/kinds/epic")>()),
  preloadEpicSurface: () => Promise.resolve(),
}));
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({ HostWorkspaceSelector: () => null }),
);
vi.mock("@/components/home/access-check-notice", () => ({
  AccessCheckNotice: () => null,
}));
vi.mock("@/components/whats-new/whats-new-notice", () => ({
  WhatsNewNotice: () => null,
}));
function balance(credits: number) {
  return userWith(
    userSubscription({
      totalPlanCredits: credits,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: credits,
    }),
    [],
  );
}
async function surface() {
  signInUserA();
  const { autoStartByUser } = useSandboxShapeMemoryStore.getState();
  useSandboxShapeMemoryStore.setState({ autoStartByUser: {} });
  onTestFinished(() => {
    route.search = {};
    useSandboxShapeMemoryStore.setState({ autoStartByUser });
  });
  host.offersShapes = true;
  host.member = balance(100);
  host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
  host.cloudModels = ["traycer-saved"];
  host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(TRAYCER_PICK);
  drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
  let version = 0;
  const page = () => (
    <DraftSurfaceContext.Provider value={id}>
      <LandingDraftSurface key={version} />
    </DraftSurfaceContext.Provider>
  );
  const view = render(page());
  act(() => {
    useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
  });
  await waitFor(() =>
    expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
  );
  act(() => {
    host.installEditor?.();
    host.snapshot?.();
    host.authored();
  });
  function show(state: "active" | "covered" | "remount") {
    if (state === "remount") version++;
    route.search = state === "covered" ? { settingsOverlay: true } : {};
    view.rerender(page());
  }
  return { show, id };
}
it.for(["Start once", "Submit landing"])(
  "keeps the credit answer to %s through Settings, until the check clears",
  async (name) => {
    const { show } = await surface();
    const short = balance(0);
    const read = Promise.resolve({ data: short, isError: false });
    host.readBalance.mockReturnValueOnce(read);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
      await read;
      host.member = short;
      show("active");
    });
    const credit = () =>
      expect(screen.getByTestId("composer-host-notice").textContent).toMatch(
        /credit/i,
      );
    credit();
    show("covered");
    show("active");
    credit();
    host.member = null;
    show("active");
    credit();
    show("remount");
    credit();
    host.member = balance(100);
    show("active");
    if (name === "Start once")
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    expect(host.readBalance).toHaveBeenCalledTimes(1);
  },
);
it("keeps a model refusal while Settings covers the draft and the catalogue is loading", async () => {
  const { show } = await surface();
  host.cloudModels = ["alternative"];
  show("active");
  const personal = Promise.resolve({ data: host.member, isError: false });
  host.readBalance.mockReturnValueOnce(personal);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    await personal;
  });
  const model = () =>
    expect(screen.getByTestId("composer-host-notice").textContent).toMatch(
      /another Traycer model/i,
    );
  model();
  show("covered");
  show("active");
  model();
  host.cloudModels = undefined;
  host.cloudFetching = true;
  show("active");
  host.cloudFetching = false;
  show("active");
  model();
});

it.for(["Start once", "Submit landing"])(
  "keeps %s credit advice when a different underlying computer is resolved",
  async (name) => {
    const { show } = await surface();
    const short = balance(0);
    const read = Promise.resolve({ data: short, isError: false });
    host.readBalance.mockReturnValueOnce(read);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
      await read;
      host.member = short;
      show("active");
    });
    const line = () => screen.getByTestId("composer-host-notice").textContent;
    expect(line()).toMatch(/credit/i);
    host.placementHostId = "other-computer";
    show("active");
    expect(line()).toMatch(/credit/i);
    expect(host.readBalance).toHaveBeenCalledTimes(1);
  },
);

it("answers a held team Send after Cancel on a replacement personal startup", async () => {
  const team = Promise.withResolvers<number | null>();
  const held = vi.fn(() => team.promise);
  const read = vi
    .spyOn(balances, "useReadTeamBundleBalance")
    .mockReturnValue(held);
  onTestFinished(() => {
    team.resolve(null);
    read.mockRestore();
  });
  const { id } = await surface();
  const stages = useStagedSandboxStore.getState();
  const start = () =>
    stages.report(SURFACE, {
      phase: "creating",
      ownerId: id,
      draftStart: true,
      clientRequestId: "launch",
    });
  act(() => {
    stages.stage(SURFACE, {
      ...NEW_STAGE,
      configuration: { kind: "team", teamId: "t", teamName: "Team" },
    });
    start();
  });
  const personal = Promise.resolve({ data: host.member, isError: false });
  host.readBalance.mockReturnValueOnce(personal);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
    await personal;
  });
  expect(host.readBalance).toHaveBeenCalledTimes(1);
  expect(held).toHaveBeenCalledExactlyOnceWith("t");
  act(() => {
    stages.stage(SURFACE, NEW_STAGE);
    start();
    cancelStagedSandboxByPerson(SURFACE);
  });
  await act(async () => {
    team.resolve(null);
    await team.promise;
  });
  expect(screen.getAllByText("Message not sent. Try again.")).toHaveLength(1);
  expect(host.startTask).not.toHaveBeenCalled();
});
