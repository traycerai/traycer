import { useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { buildDocxFixture } from "@traycer-clients/shared/test-fixtures/docx-document";
import DocxPreview from "@/components/epic-canvas/docx-preview/docx-preview";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { TileSelectAllBridge } from "@/components/epic-canvas/tile-select-all-bridge";
import { useTileFindStore } from "@/stores/tile-find";
import { createAppQueryClient } from "@/lib/query-client";
import "@/index.css";

function makeDocxUrl(label: "ALPHA" | "BETA"): string {
  const bytes = buildDocxFixture({
    pages: [
      {
        paragraphs: [
          [
            `${label}-SEARCH`,
            ` appears on page one in two Word runs for ${label}.`,
          ],
        ],
      },
      {
        paragraphs: [
          [
            `${label} page two has enough text to make page navigation visible.`,
          ],
        ],
      },
      {
        paragraphs: [
          [`${label} page three is the final page in this real docx fixture.`],
        ],
      },
    ],
    inlineImagePng: null,
  });
  return URL.createObjectURL(
    new Blob([bytes.slice().buffer], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
}

const urls = {
  alpha: makeDocxUrl("ALPHA"),
  beta: makeDocxUrl("BETA"),
};
const queryClient = createAppQueryClient();

interface WordTileProps {
  readonly id: "alpha" | "beta";
  readonly label: "ALPHA" | "BETA";
}

export function WordTile({ id, label }: WordTileProps): ReactNode {
  return (
    <section
      data-word-tile={id}
      data-tile-instance-id={id}
      aria-label={`${label} Word document`}
    >
      <TileFindScope
        node={{ id: `word-${id}`, instanceId: id, type: "workspace-file" }}
        viewTabId="word-preview-browser-regression"
        tileId={id}
        epicId="word-preview-browser-regression"
        // Keep alpha as the active owner while beta remains mounted. This lets
        // the keyboard select-all assertion prove that the second shadow tree
        // is excluded from the active tile's range.
        isActive={id === "alpha"}
      >
        <DocxPreview
          url={urls[id]}
          fileName={`${label.toLowerCase()}.docx`}
          compact={false}
          toolbarActions={null}
          onRenderFailure={() => {
            document
              .getElementById("test-state")
              ?.setAttribute(`data-${id}-render-failed`, "true");
          }}
        />
      </TileFindScope>
    </section>
  );
}

export function Fixture(): ReactNode {
  useEffect(() => {
    return () => {
      URL.revokeObjectURL(urls.alpha);
      URL.revokeObjectURL(urls.beta);
      useTileFindStore.getState().resetForTests();
    };
  }, []);

  return (
    <main id="fixtures">
      <TileSelectAllBridge />
      <output id="test-state" />
      <WordTile id="alpha" label="ALPHA" />
      <WordTile id="beta" label="BETA" />
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <Fixture />
  </QueryClientProvider>,
);
