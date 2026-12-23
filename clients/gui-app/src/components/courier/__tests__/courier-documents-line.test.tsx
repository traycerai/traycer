import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import type { CourierDocuments } from "@/components/courier/courier-documents";
import { courierDocumentChange } from "./courier-document-test-support";

afterEach(cleanup);

function documents(changes: CourierDocuments["documents"]): CourierDocuments {
  return { documents: changes };
}

describe("Focused document line wording", () => {
  it("renders the created name and the count of updated tickets", () => {
    render(
      <CourierDocumentsLine
        lineId="wording-line"
        documents={documents([
          courierDocumentChange({
            artifactId: "created-doc",
            artifactKind: "html",
            title: "Document cloud",
            change: "created",
            changes: 1,
            changedAt: 1,
            diff: null,
          }),
          courierDocumentChange({
            artifactId: "ticket-a",
            artifactKind: "ticket",
            title: "Document alpha",
            change: "edited",
            changes: 1,
            changedAt: 2,
            diff: null,
          }),
          courierDocumentChange({
            artifactId: "ticket-b",
            artifactKind: "ticket",
            title: "Document beta",
            change: "edited",
            changes: 1,
            changedAt: 3,
            diff: null,
          }),
          courierDocumentChange({
            artifactId: "ticket-c",
            artifactKind: "ticket",
            title: "Document gamma",
            change: "edited",
            changes: 1,
            changedAt: 4,
            diff: null,
          }),
          courierDocumentChange({
            artifactId: "ticket-d",
            artifactKind: "ticket",
            title: "Document delta",
            change: "edited",
            changes: 1,
            changedAt: 5,
            diff: null,
          }),
        ])}
      />,
    );
    expect(screen.getByText("Created")).toBeTruthy();
    expect(screen.getByText("Document cloud")).toBeTruthy();
    expect(screen.getByText("Updated").parentElement?.textContent).toContain(
      "4 tickets",
    );
  });

  it("shows one deleted name as plain text and counts two deleted tickets", () => {
    render(
      <CourierDocumentsLine
        lineId="deleted-line"
        documents={documents([
          courierDocumentChange({
            artifactId: "deleted-doc",
            artifactKind: "spec",
            title: "Document removed",
            change: "deleted",
            changes: 1,
            changedAt: 1,
            diff: null,
          }),
        ])}
      />,
    );
    expect(screen.getByText("Deleted").parentElement?.textContent).toContain(
      "Document removed",
    );
    expect(
      screen.queryByRole("button", { name: "Open Document removed" }),
    ).toBeNull();
    cleanup();
    render(
      <CourierDocumentsLine
        lineId="deleted-count-line"
        documents={documents([
          courierDocumentChange({
            artifactId: "deleted-a",
            artifactKind: "ticket",
            title: "Document alpha",
            change: "deleted",
            changes: 1,
            changedAt: 2,
            diff: null,
          }),
          courierDocumentChange({
            artifactId: "deleted-b",
            artifactKind: "ticket",
            title: "Document beta",
            change: "deleted",
            changes: 1,
            changedAt: 3,
            diff: null,
          }),
        ])}
      />,
    );
    expect(screen.getByText("Deleted").parentElement?.textContent).toContain(
      "2 tickets",
    );
  });
});
