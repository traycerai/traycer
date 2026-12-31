/**
 * The row-grade readers of one artifact (tab title and glyph, status pill,
 * comments target, loose-file test) draw from its pin when the task is read
 * through the index lane.
 */
import type { ReactElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  EpicNodeTabIcon,
  FileArtifactIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import {
  NO_CHAT_TITLE_OWNER,
  useEpicTabDisplayTitle,
  useIsLooseFileArtifact,
} from "@/lib/epic-selectors";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { useLiveArtifactStatus } from "@/hooks/epic/use-live-artifact-status";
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

function TitleProbe(props: { type: string; id: string }): ReactElement {
  const title = useEpicTabDisplayTitle(
    {
      id: props.id,
      name: "Saved name",
      type: props.type,
      hostId: null,
      titleOwner: NO_CHAT_TITLE_OWNER,
    },
    TASK_EPIC_ID,
    null,
  );
  return <p role="status">{title.display}</p>;
}

function shownTitle(): string | null {
  return screen.getByRole("status").textContent;
}

describe("a tab title read through the index lane", () => {
  it("follows the artifact's pin, and a rename answer updates it", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    render(
      <InIndexLaneTask>
        <TitleProbe type="spec" id="doc" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shownTitle()).toBe("Design doc"));

    onTheLane(() => lane.upsert([entryOf("doc", { title: "Renamed doc" })]));

    await waitFor(() => expect(shownTitle()).toBe("Renamed doc"));
  });

  it("keeps the title last heard while the pin waits for its answer again", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    render(
      <InIndexLaneTask>
        <TitleProbe type="spec" id="doc" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shownTitle()).toBe("Design doc"));

    onTheLane(() => lane.session.drop());

    expect(shownTitle()).toBe("Design doc");
  });

  it("never pins a chat tab", async () => {
    const lane = indexLaneWith([entryOf("chat-1", { title: "Not a chat" })]);
    render(
      <InIndexLaneTask>
        <TitleProbe type="chat" id="chat-1" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(lane.sessions).toHaveLength(1));

    expect(lane.session.sentOfKind("pin")).toEqual([]);
    expect(shownTitle()).not.toBe("Not a chat");
  });
});

describe("a file's tab glyph read through the index lane", () => {
  it("is drawn from the file's name, and asks for no content", async () => {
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
              name: "intro.mp3",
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

    await waitFor(() =>
      expect(screen.getByTestId("tab").innerHTML).toBe(
        screen.getByTestId("reference").innerHTML,
      ),
    );
    expect(
      lane.session
        .sentOfKind("pin")
        .flatMap((frame) => frame.pins.map((pin) => pin.grade)),
    ).toEqual(["row"]);
  });
});

function StatusProbe(): ReactElement {
  return <p role="status">{String(useLiveArtifactStatus("ticket-1"))}</p>;
}

describe("a ticket's status read through the index lane", () => {
  it("follows the pin's status", async () => {
    const lane = indexLaneWith([entryOf("ticket-1", { kind: "ticket" })]);
    render(
      <InIndexLaneTask>
        <StatusProbe />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shownTitle()).toBe("0"));
    const row = lane.entry("ticket-1");
    if (row === undefined || row.artifact.kind !== "ticket") {
      throw new Error("fixture lost its ticket");
    }

    const ticket = row.artifact;

    onTheLane(() =>
      lane.upsert([{ ...row, artifact: { ...ticket, status: 2 } }]),
    );

    await waitFor(() => expect(shownTitle()).toBe("2"));
  });
});

function TargetProbe(props: { id: string; nodeType: string }): ReactElement {
  const target = useArtifactCommentTarget(props.id, props.nodeType);
  return (
    <p role="status">
      {target === null
        ? "none"
        : `${target.kind}:${target.title}:${String(target.commentable)}:${String(target.takesReaderComments)}`}
    </p>
  );
}

describe("the comments target read through the index lane", () => {
  it.each(["slides/deck.pptx", "slides/deck.pdf", "slides/DECK.PDF"])(
    "makes %s commentable by its name",
    async (relativePath) => {
      indexLaneWith([
        entryOf("deck", { kind: "file", title: "deck", relativePath }),
      ]);
      render(
        <InIndexLaneTask>
          <TargetProbe id="deck" nodeType="file" />
        </InIndexLaneTask>,
      );

      await waitFor(() => expect(shownTitle()).toBe("file:deck:true:true"));
    },
  );

  it("keeps a presentation commentable by its object's media type after its content answer is gone, and closed to readers", async () => {
    const deck = (content: FakeIndexEntry["content"]): FakeIndexEntry => ({
      ...entryOf("bin", {
        kind: "file",
        title: "bin",
        relativePath: "files/deck.bin",
      }),
      content,
    });
    const lane = indexLaneWith([
      deck({
        refs: "object",
        object: {
          sha256: "c".repeat(64),
          byteLength: 12,
          mediaType:
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          status: "published",
        },
      }),
    ]);
    render(
      <InIndexLaneTask>
        <TargetProbe id="bin" nodeType="file" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shownTitle()).toBe("file:bin:false:false"));
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");

    // An open tile holds the content grade, and the glyph reads what it got.
    onTheLane(() => {
      session.acquirePin("bin", "content");
    });
    await waitFor(() => expect(shownTitle()).toBe("file:bin:true:false"));

    onTheLane(() => lane.upsert([deck(null)]));

    await waitFor(() =>
      expect(
        lane.session
          .sentOfKind("pin")
          .flatMap((frame) => frame.pins)
          .map((pin) => pin.grade),
      ).toEqual(["row", "content"]),
    );
    expect(shownTitle()).toBe("file:bin:true:false");
  });

  it("never pins a node that is not an artifact", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    render(
      <InIndexLaneTask>
        <TargetProbe id="doc" nodeType="workspace-file" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(lane.sessions).toHaveLength(1));

    expect(lane.session.sentOfKind("pin")).toEqual([]);
    expect(shownTitle()).toBe("none");
  });
});

function LooseProbe(props: { id: string }): ReactElement {
  return <p role="status">{String(useIsLooseFileArtifact(props.id))}</p>;
}

describe("whether an artifact is a loose file, read through the index lane", () => {
  it("reads the pin's layout, and not a deleted artifact", async () => {
    const lane = indexLaneWith([
      entryOf("page", { kind: "html", relativePath: "page.html" }),
    ]);
    render(
      <InIndexLaneTask>
        <LooseProbe id="page" />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(shownTitle()).toBe("true"));

    onTheLane(() => lane.remove([markerOf("page")]));

    await waitFor(() => expect(shownTitle()).toBe("false"));
  });
});
