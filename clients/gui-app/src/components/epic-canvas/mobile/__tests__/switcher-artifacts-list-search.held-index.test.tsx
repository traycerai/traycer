/** The phone list's search field across a hold of the task's index. */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { SwitcherArtifactsList } from "../switcher-artifacts-list";

// One response object for every render, as the query cache answers.
const searchAnswer = vi.hoisted(() => ({
  outcome: "ready" as const,
  results: [],
  truncated: false,
}));
vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: () => ({
    computerNeeded: false,
    isSuccess: true,
    isError: false,
    isFetching: false,
    data: searchAnswer,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/components/epic-canvas/mobile/use-switcher-activate", () => ({
  useSwitcherActivate: () => () => undefined,
}));
vi.mock(
  "@/components/epic-canvas/mobile/switcher-create-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/mobile/switcher-create-actions")
    >()),
    SwitcherNewArtifactMenu: () => null,
  }),
);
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
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-held-phone-search";
const TAB_ID = "tab-held-phone-search";

let rig: IndexLaneRig;

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

beforeEach(() => {
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  rig.lane.upsert([entryOf("spec-a", { title: "A" })]);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
});

describe("the phone list's artifact search across a hold of the task's index", () => {
  it("keeps the same field with its text through the hold and after it", async () => {
    render(
      <WhenTaskOpen>
        <SwitcherArtifactsList
          epicId={EPIC_ID}
          tabId={TAB_ID}
          onClose={() => undefined}
        />
      </WhenTaskOpen>,
      { wrapper: rig.Wrapper },
    );
    const input =
      await screen.findByLabelText<HTMLInputElement>("Search artifacts");
    fireEvent.change(input, { target: { value: "needle" } });
    expect(input.value).toBe("needle");

    act(() => rig.lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();

    expect(screen.queryByLabelText("Search artifacts")).toBe(input);
    expect(input.value).toBe("needle");

    act(() => rig.lane.setIndexConfirmed(true));

    expect(screen.queryByLabelText("Search artifacts")).toBe(input);
    expect(input.value).toBe("needle");
  });
});
