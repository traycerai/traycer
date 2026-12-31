/**
 * The tab title, status, file glyph and loose-file test of one artifact while
 * its task's index is held.
 */
import type { ReactElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  EpicNodeTabIcon,
  FileArtifactIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { useLiveArtifactStatus } from "@/hooks/epic/use-live-artifact-status";
import {
  NO_CHAT_TITLE_OWNER,
  useEpicTabDisplayTitle,
  useIsLooseFileArtifact,
} from "@/lib/epic-selectors";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "./index-lane-task";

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

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

function shown(): string | null {
  return screen.getByRole("status").textContent;
}

/** Holds the index, and checks the hold reached the controller's gate. */
function holdIndex(lane: FakeEpicIndexLane): void {
  onTheLane(() => lane.session.drop());
  expect(
    getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
  ).toBeNull();
}

function TitleProbe(): ReactElement {
  const title = useEpicTabDisplayTitle(
    {
      id: "doc",
      name: "Saved name",
      type: "spec",
      hostId: null,
      titleOwner: NO_CHAT_TITLE_OWNER,
    },
    TASK_EPIC_ID,
    null,
  );
  return <p role="status">{title.display}</p>;
}

async function renderTitle(): Promise<FakeEpicIndexLane> {
  const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
  render(
    <InIndexLaneTask>
      <TitleProbe />
    </InIndexLaneTask>,
  );
  await waitFor(() => expect(shown()).toBe("Design doc"));
  return lane;
}

describe("a tab title while the task's index is held", () => {
  it("keeps the artifact's title", async () => {
    const lane = await renderTitle();

    holdIndex(lane);

    expect(shown()).toBe("Design doc");
  });

  it("returns to the saved name when the lane moves to another epoch and the task is not re-served", async () => {
    const lane = await renderTitle();
    onTheLane(() => lane.setIndexConfirmed(false));

    onTheLane(() => lane.changeAuthorityEpoch("epoch-2"));

    expect(shown()).toBe("Saved name");
  });

  it("returns to the saved name when access to the task is lost", async () => {
    await renderTitle();
    const { handle } = getEpicSessionController().readTabSnapshot(
      TASK_EPIC_ID,
      "tab-index-lane",
    );
    if (handle === null) throw new Error("the task has not opened");

    act(() => handle.store.setState({ accessLost: true }));

    expect(shown()).toBe("Saved name");
  });
});

function StatusProbe(): ReactElement {
  return <p role="status">{String(useLiveArtifactStatus("ticket-1"))}</p>;
}

describe("a ticket's status while the task's index is held", () => {
  it("keeps the status last confirmed", async () => {
    const lane = indexLaneWith([entryOf("ticket-1", { kind: "ticket" })]);
    const row = lane.entry("ticket-1");
    if (row === undefined || row.artifact.kind !== "ticket") {
      throw new Error("fixture lost its ticket");
    }
    lane.upsert([{ ...row, artifact: { ...row.artifact, status: 2 } }]);
    render(
      <InIndexLaneTask>
        <StatusProbe />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shown()).toBe("2"));

    holdIndex(lane);

    expect(shown()).toBe("2");
  });
});

describe("a file's tab glyph while the task's index is held", () => {
  it("keeps the viewer's glyph", async () => {
    const lane = indexLaneWith([
      entryOf("deck", { kind: "file", relativePath: "talks/intro.mp3" }),
    ]);
    render(
      <InIndexLaneTask>
        <span data-testid="tab">
          <EpicNodeTabIcon
            node={{
              id: "deck",
              instanceId: "i-1",
              type: "file",
              name: "intro",
              hostId: "host-test",
            }}
            epicId={TASK_EPIC_ID}
            variant="static"
            className="size-4"
            defaultIcon={undefined}
          />
        </span>
        <span data-testid="reference">
          <FileArtifactIcon viewer="audio" className="size-4" />
        </span>
      </InIndexLaneTask>,
    );
    const glyph = () => screen.getByTestId("tab").innerHTML;
    const audio = () => screen.getByTestId("reference").innerHTML;
    await waitFor(() => expect(glyph()).toBe(audio()));

    holdIndex(lane);

    expect(glyph()).toBe(audio());
  });
});

function LooseProbe(): ReactElement {
  return <p role="status">{String(useIsLooseFileArtifact("page"))}</p>;
}

describe("whether an artifact is a loose file while the task's index is held", () => {
  it("keeps the answer last confirmed", async () => {
    const lane = indexLaneWith([
      entryOf("page", { kind: "html", relativePath: "page.html" }),
    ]);
    render(
      <InIndexLaneTask>
        <LooseProbe />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shown()).toBe("true"));

    holdIndex(lane);

    expect(shown()).toBe("true");
  });
});
