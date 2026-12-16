import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EpicIndexPinGrade } from "@traycer/protocol/host/epic/index-subscribe";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  indexStreamClientFactory,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  artifactReadMarksPort,
  useArtifactReadMarksStore,
} from "@/stores/epics/artifact-read-marks-store";
import {
  createArtifactIndexSession,
  type ArtifactIndexSession,
} from "../artifact-index-session";
import { ArtifactIndexSessionContext } from "../artifact-index-session-context";
import { useArtifactPin } from "../use-artifact-pin";

function PinProbe({
  artifactId,
  grade,
}: {
  artifactId: string | null;
  grade: EpicIndexPinGrade;
}): ReactElement {
  const view = useArtifactPin(artifactId, grade);
  return (
    <div>
      <p role="status">{view === null ? "none" : view.state}</p>
      {view?.state === "live" ? (
        <p role="note">
          {view.row.artifact.title}
          {view.content === null
            ? " (row)"
            : ` (content ${view.content.coverage})`}
        </p>
      ) : null}
    </div>
  );
}

interface Opened {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
}

function openLane(): Opened {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf("doc", { title: "Design doc" })]);
  lane.remove([markerOf("gone")]);
  const session = createArtifactIndexSession({
    epicId: "epic-1",
    streamClientFactory: indexStreamClientFactory(lane),
    readMarks: artifactReadMarksPort("epic-1"),
    schedule: queueMicrotask,
    now: () => performance.now(),
  });
  return { lane, session };
}

function renderPin(
  opened: Opened,
  artifactId: string | null,
  grade: EpicIndexPinGrade,
) {
  return render(
    <ArtifactIndexSessionContext.Provider value={opened.session}>
      <PinProbe artifactId={artifactId} grade={grade} />
    </ArtifactIndexSessionContext.Provider>,
  );
}

describe("useArtifactPin", () => {
  afterEach(cleanup);

  beforeEach(() => {
    localStorage.clear();
    useArtifactReadMarksStore.setState({ marksByEpic: {} });
  });

  it("is pending until the lane answers, then live with the row", async () => {
    renderPin(openLane(), "doc", "row");

    expect(screen.getByRole("status").textContent).toBe("pending");
    expect(await screen.findByText("live")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toBe("Design doc (row)");
  });

  it("carries the content references of a content-grade pin", async () => {
    renderPin(openLane(), "doc", "content");

    const note = await screen.findByRole("note");
    expect(note.textContent).toBe("Design doc (content unavailable)");
  });

  it("is deleted for a deleted artifact", async () => {
    renderPin(openLane(), "gone", "row");

    expect(await screen.findByText("deleted")).toBeTruthy();
  });

  it("is unknownId for an id the index does not know", async () => {
    renderPin(openLane(), "nope", "row");

    expect(await screen.findByText("unknownId")).toBeTruthy();
  });

  it("is none with no id to pin", () => {
    const opened = openLane();
    renderPin(opened, null, "row");

    expect(screen.getByRole("status").textContent).toBe("none");
    expect(opened.lane.session.sentOfKind("pin")).toEqual([]);
  });

  it("is none where the task is not read through the index lane", () => {
    render(<PinProbe artifactId="doc" grade="row" />);

    expect(screen.getByRole("status").textContent).toBe("none");
  });

  it("unpins when the component unmounts", async () => {
    const opened = openLane();
    const view = renderPin(opened, "doc", "row");
    await screen.findByText("live");

    view.unmount();

    await waitFor(() => {
      expect(opened.lane.session.sentOfKind("unpin")).toEqual([
        expect.objectContaining({ artifactIds: ["doc"] }),
      ]);
    });
  });
});
