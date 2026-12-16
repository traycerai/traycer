import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  EpicIndexContent,
  EpicIndexPinGrade,
} from "@traycer/protocol/host/epic/index-subscribe";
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

function contentLabel(content: EpicIndexContent | null): string {
  if (content === null) return " (row)";
  if (content.coverage === "confirmed") {
    return ` (content confirmed ${content.refs.refs})`;
  }
  if (content.coverage === "local") {
    const status =
      content.refs.refs === "object" ? content.refs.object.status : "head";
    return ` (content local ${content.refs.refs} ${status})`;
  }
  return " (content unavailable)";
}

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
          {contentLabel(view.content)}
        </p>
      ) : null}
      {view?.state === "live" ? (
        <p role="log">
          {view.readToken === null
            ? "no token"
            : `token ${view.readToken.history}:${view.readToken.activity}`}
        </p>
      ) : null}
    </div>
  );
}

/** Every session a test opened, disposed after it so none keeps listening to the shared marks store. */
const openedSessions: ArtifactIndexSession[] = [];

interface Opened {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the flushes the session scheduled, inside `act`. */
  settle(): void;
}

function openLane(): Opened {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  return openOn(lane);
}

function openOn(lane: FakeEpicIndexLane): Opened {
  lane.upsert([
    entryOf("doc", { title: "Design doc" }),
    entryOf("busy", { title: "Busy doc", activity: "9" }),
    entryOf("data", { title: "data.txt", kind: "file" }),
  ]);
  lane.remove([markerOf("gone")]);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-1",
    streamClientFactory: indexStreamClientFactory(lane),
    readMarks: artifactReadMarksPort("epic-1"),
    schedule: (task) => tasks.push(task),
    now: () => performance.now(),
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    settle: () => {
      act(() => {
        for (
          let task = tasks.shift();
          task !== undefined;
          task = tasks.shift()
        ) {
          task();
        }
      });
    },
  };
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

function status(): string | null {
  return screen.getByRole("status").textContent;
}

describe("useArtifactPin", () => {
  beforeEach(() => {
    localStorage.clear();
    useArtifactReadMarksStore.setState({ marksByEpic: {} });
  });

  afterEach(() => {
    cleanup();
    for (const session of openedSessions.splice(0)) session.dispose();
  });

  it("shows a file's local object, its unknown status an ordinary answer, and the confirmed one again after it", () => {
    const opened = openLane();
    renderPin(opened, "data", "content");
    opened.settle();

    act(() => {
      opened.lane.setLocalContent("data", {
        refs: "object",
        object: {
          sha256: "e".repeat(64),
          byteLength: 3,
          mediaType: "text/plain",
          status: "unknown",
        },
      });
    });
    expect(status()).toBe("live");
    expect(screen.getByRole("note").textContent).toBe(
      "data.txt (content local object unknown)",
    );
    act(() => {
      opened.lane.setLocalContent("data", null);
    });

    expect(screen.getByRole("note").textContent).toBe(
      "data.txt (content confirmed object)",
    );
  });

  it("is pending until the lane answers, then live with the row", () => {
    const opened = openLane();
    renderPin(opened, "doc", "row");
    expect(status()).toBe("pending");

    opened.settle();

    expect(status()).toBe("live");
    expect(screen.getByRole("note").textContent).toBe("Design doc (row)");
  });

  it("carries the confirmed object reference of a file pinned at the content grade", () => {
    const opened = openLane();
    renderPin(opened, "data", "content");

    opened.settle();

    expect(screen.getByRole("note").textContent).toBe(
      "data.txt (content confirmed object)",
    );
  });

  it("carries content unavailable for a markdown artifact the lane holds no confirmed content for", () => {
    const opened = openLane();
    renderPin(opened, "doc", "content");

    opened.settle();

    expect(screen.getByRole("note").textContent).toBe(
      "Design doc (content unavailable)",
    );
  });

  it("is deleted for a deleted artifact", () => {
    const opened = openLane();
    renderPin(opened, "gone", "row");

    opened.settle();

    expect(status()).toBe("deleted");
  });

  it("is unknownId for an id the index does not know", () => {
    const opened = openLane();
    renderPin(opened, "nope", "row");

    opened.settle();

    expect(status()).toBe("unknownId");
  });

  it("is none with no id to pin", () => {
    const opened = openLane();
    renderPin(opened, null, "row");

    opened.settle();

    expect(status()).toBe("none");
    expect(opened.lane.session.sentOfKind("pin")).toEqual([]);
  });

  it("is none where the task is not read through the index lane", () => {
    render(<PinProbe artifactId="doc" grade="row" />);

    expect(status()).toBe("none");
  });

  it("carries the read token of the activity drawn, in the history it was answered under", () => {
    const opened = openLane();
    renderPin(opened, "busy", "row");

    opened.settle();

    expect(screen.getByRole("log").textContent).toBe("token history-1:9");
  });

  it("carries no read token for an artifact with no activity", () => {
    const opened = openLane();
    renderPin(opened, "doc", "row");

    opened.settle();

    expect(screen.getByRole("log").textContent).toBe("no token");
  });

  it("carries no read token for an answer given while read state is withheld", () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.setWithheld("cutNotPublished");
    const opened = openOn(lane);
    renderPin(opened, "busy", "row");

    opened.settle();

    expect(screen.getByRole("log").textContent).toBe("no token");
  });

  it("unpins when the component unmounts", () => {
    const opened = openLane();
    const view = renderPin(opened, "doc", "row");
    opened.settle();
    expect(status()).toBe("live");

    view.unmount();
    opened.settle();

    expect(opened.lane.session.sentOfKind("unpin")).toEqual([
      expect.objectContaining({ artifactIds: ["doc"] }),
    ]);
  });
});
