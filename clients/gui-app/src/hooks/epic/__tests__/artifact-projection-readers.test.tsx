/**
 * The readers that switch between a pin and the projection read the projection
 * exactly as before where the task has no index session.
 */
import type { ReactElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  NO_CHAT_TITLE_OWNER,
  useEpicTabDisplayTitle,
  useIsLooseFileArtifact,
} from "@/lib/epic-selectors";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { createAppQueryClient } from "@/lib/query-client";
import {
  disposeArtifactEpicSessions,
  withArtifactEpicSession,
} from "@/components/chat/segments/__tests__/artifact-epic-session";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";

function projected(
  overrides: Partial<ArtifactProjection> & Pick<ArtifactProjection, "id">,
): ArtifactProjection {
  return {
    kind: "spec",
    title: "Projected spec",
    folderName: "",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    layout: "file",
    ...overrides,
  };
}

function Probe(props: { id: string }): ReactElement {
  const title = useEpicTabDisplayTitle(
    {
      id: props.id,
      name: "Saved name",
      type: "spec",
      hostId: null,
      titleOwner: NO_CHAT_TITLE_OWNER,
    },
    "epic-1",
    null,
  );
  const target = useArtifactCommentTarget(props.id, "spec");
  return (
    <p role="status">
      {`${title.display}|${target === null ? "none" : `${target.title}:${String(target.commentable)}`}|${String(useIsLooseFileArtifact(props.id))}`}
    </p>
  );
}

afterEach(() => {
  cleanup();
  disposeArtifactEpicSessions();
});

describe("the pin-or-projection readers with no index session", () => {
  it("read the artifact's title, comment target and layout from the projection", () => {
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        {withArtifactEpicSession(
          [projected({ id: "doc" })],
          <Probe id="doc" />,
        )}
      </QueryClientProvider>,
    );

    expect(screen.getByRole("status").textContent).toBe(
      "Projected spec|Projected spec:true|true",
    );
  });
});

function TargetProbe(props: { id: string }): ReactElement {
  const target = useArtifactCommentTarget(props.id, "file");
  return (
    <p role="status">
      {`${String(target?.commentable)}|${String(target?.takesReaderComments)}`}
    </p>
  );
}

const PRESENTATION =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

describe("who can comment on an artifact read from the projection", () => {
  it.each([
    { what: "a Markdown artifact", kind: "spec" as const, readers: true },
    { what: "a page", kind: "html" as const, readers: false },
    { what: "a canvas", kind: "canvas" as const, readers: false },
  ])(
    "offers comments on $what, and takes readers': $readers",
    ({ kind, readers }) => {
      render(
        <QueryClientProvider client={createAppQueryClient()}>
          {withArtifactEpicSession(
            [projected({ id: "doc", kind })],
            <TargetProbe id="doc" />,
          )}
        </QueryClientProvider>,
      );

      expect(screen.getByRole("status").textContent).toBe(
        `true|${String(readers)}`,
      );
    },
  );

  it.each([
    { name: "Report.PDF", mediaType: "application/pdf", shown: "true|true" },
    { name: "deck.PpTx", mediaType: PRESENTATION, shown: "true|true" },
    { name: "deck.bin", mediaType: PRESENTATION, shown: "true|false" },
    { name: "scan", mediaType: "application/pdf", shown: "true|false" },
    { name: "figures.xlsx", mediaType: "text/plain", shown: "false|false" },
  ])(
    "reads the file $name of $mediaType as $shown",
    ({ name, mediaType, shown }) => {
      render(
        <QueryClientProvider client={createAppQueryClient()}>
          {withArtifactEpicSession(
            [
              projected({
                id: "doc",
                kind: "file",
                relativePath: name,
                object: {
                  sha256: "a".repeat(64),
                  byteLength: 12,
                  mediaType,
                  status: "published",
                },
              }),
            ],
            <TargetProbe id="doc" />,
          )}
        </QueryClientProvider>,
      );

      expect(screen.getByRole("status").textContent).toBe(shown);
    },
  );
});
