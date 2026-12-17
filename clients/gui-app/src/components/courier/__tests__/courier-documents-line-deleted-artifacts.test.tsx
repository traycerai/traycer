import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import { openBotSession } from "@/components/courier/__tests__/courier-bot-session-fixture";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { CourierDocuments } from "@/components/courier/courier-documents";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { courierDocumentChange } from "@/components/courier/__tests__/courier-document-test-support";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function sessionWithDeletedRecords(): OpenEpicStoreHandle {
  const session = openBotSession("Release helper");
  session.store.setState((state) => ({
    ...state,
    artifacts: {
      ...state.artifacts,
      allIds: ["overlap"],
      byId: {
        overlap: {
          id: "overlap",
          kind: "ticket",
          title: "Live title",
          folderName: "overlap",
          parentId: null,
          artifactRoomId: null,
          createdAt: 0,
          updatedAt: 0,
          status: null,
          createdManually: false,
        },
      },
    },
    deletedArtifacts: {
      allIds: ["deleted", "overlap"],
      byId: {
        deleted: {
          id: "deleted",
          kind: "ticket",
          title: "Renamed",
          deletedAt: new Date(0).toISOString(),
          status: null,
        },
        overlap: {
          id: "overlap",
          kind: "ticket",
          title: "Former live title",
          deletedAt: new Date(0).toISOString(),
          status: null,
        },
      },
    },
  }));
  return session;
}

function renderLine(
  session: OpenEpicStoreHandle,
  documents: CourierDocuments,
): void {
  render(
    <TabHostProvider hostId="host-1">
      <EpicSessionContext value={session}>
        <CourierDocumentsLine
          lineId="deleted-record-line"
          documents={documents}
        />
      </EpicSessionContext>
    </TabHostProvider>,
  );
}

describe("Focused document names with deleted artifact records", () => {
  it("uses the deleted record's title when the change stored no title", () => {
    renderLine(sessionWithDeletedRecords(), {
      documents: [
        courierDocumentChange({
          artifactId: "deleted",
          artifactKind: "ticket",
          title: null,
          change: "deleted",
          changes: 1,
          changedAt: 1,
          diff: null,
        }),
      ],
    });
    expect(screen.getByText("Renamed", { exact: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
    expect(screen.getByText("Deleted").parentElement?.textContent).toContain(
      "Renamed",
    );
  });

  it("does not offer an earlier update while the artifact has a deleted record", () => {
    renderLine(sessionWithDeletedRecords(), {
      documents: [
        courierDocumentChange({
          artifactId: "overlap",
          artifactKind: "ticket",
          title: "Earlier title",
          change: "edited",
          changes: 1,
          changedAt: 2,
          diff: null,
        }),
      ],
    });
    expect(
      screen.queryByRole("button", { name: "Open Former live title" }),
    ).toBeNull();
  });
});
