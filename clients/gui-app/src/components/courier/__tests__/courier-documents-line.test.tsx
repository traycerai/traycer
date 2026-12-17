import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CourierDocumentsLine } from "@/components/courier/courier-documents-line";
import type { CourierDocuments } from "@/components/courier/courier-documents";

afterEach(cleanup);

function documents(changes: CourierDocuments["documents"]): CourierDocuments {
  return { documents: changes };
}

describe("Focused document line wording", () => {
  it("renders the created name and the count of updated tickets", () => {
    render(
      <CourierDocumentsLine
        documents={documents([
          {
            artifactId: "created-doc",
            artifactKind: "html",
            title: "Document cloud",
            change: "created",
          },
          {
            artifactId: "ticket-a",
            artifactKind: "ticket",
            title: "Document alpha",
            change: "edited",
          },
          {
            artifactId: "ticket-b",
            artifactKind: "ticket",
            title: "Document beta",
            change: "edited",
          },
          {
            artifactId: "ticket-c",
            artifactKind: "ticket",
            title: "Document gamma",
            change: "edited",
          },
          {
            artifactId: "ticket-d",
            artifactKind: "ticket",
            title: "Document delta",
            change: "edited",
          },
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
        documents={documents([
          {
            artifactId: "deleted-doc",
            artifactKind: "spec",
            title: "Document removed",
            change: "deleted",
          },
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
        documents={documents([
          {
            artifactId: "deleted-a",
            artifactKind: "ticket",
            title: "Document alpha",
            change: "deleted",
          },
          {
            artifactId: "deleted-b",
            artifactKind: "ticket",
            title: "Document beta",
            change: "deleted",
          },
        ])}
      />,
    );
    expect(screen.getByText("Deleted").parentElement?.textContent).toContain(
      "2 tickets",
    );
  });
});
