/** The document title a bot conversation's search reads, across a hold of the task's index. */
import type { ReactElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  courierDocumentDisplayInput,
  type CourierDocumentChange,
} from "@/components/courier/courier-documents";
import { useCourierDocumentDisplay } from "@/components/courier/use-courier-document-display";
import { useCourierNames } from "@/components/courier/use-courier-names";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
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

const DOCUMENT: CourierDocumentChange = {
  artifactId: "doc",
  artifactKind: "spec",
  title: "Title as captured",
  change: "edited",
  changes: 1,
  changedAt: 1,
  diff: null,
};

/** The title the line draws, beside the one the search reads at the same render. */
function Probe(): ReactElement {
  const drawn = useCourierDocumentDisplay(
    courierDocumentDisplayInput(DOCUMENT),
  );
  const names = useCourierNames();
  return (
    <>
      <p data-testid="drawn">{drawn.title}</p>
      <p data-testid="searched">{names().ofDocument(DOCUMENT)}</p>
    </>
  );
}

const textOf = (testId: string): string | null =>
  screen.getByTestId(testId).textContent;

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("a bot conversation's document names across a hold of the task's index", () => {
  it("searches the title the line draws, through the hold and after it", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    const tree = () => (
      <InIndexLaneTask>
        <TabHostProvider hostId="tab-host">
          <Probe />
        </TabHostProvider>
      </InIndexLaneTask>
    );
    render(tree());
    await waitFor(() => expect(textOf("drawn")).toBe("Design doc"));
    expect(textOf("searched")).toBe("Design doc");

    onTheLane(() => lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull();

    expect(textOf("drawn")).toBe("Design doc");
    expect(textOf("searched")).toBe("Design doc");

    onTheLane(() => lane.setIndexConfirmed(true));

    expect(textOf("searched")).toBe("Design doc");
  });
});
