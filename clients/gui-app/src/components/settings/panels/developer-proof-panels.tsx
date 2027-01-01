import type { ReactNode } from "react";
import { deferredComponent } from "@/lib/deferred-component";

// The proof pages for developers (`DEV_ONLY_SETTINGS_SECTION_IDS`). The flag is
// around the imports, not inside the pages, because that is what drops their
// code and the test fixtures they use from a released build.

const artifactProof = import.meta.env.DEV
  ? deferredComponent(
      () =>
        import("@/routes/settings-dev-artifact-proof-route-components").then(
          (module) => module.ArtifactProof,
        ),
      null,
    )
  : null;

const canvasProof = import.meta.env.DEV
  ? deferredComponent(
      () =>
        import("@/routes/settings-dev-canvas-proof-route-components").then(
          (module) => module.CanvasProof,
        ),
      null,
    )
  : null;

/** A deep link still resolves in a released build, and finds nothing. */
export function ArtifactProofPanel(): ReactNode {
  return artifactProof === null ? <NotFound /> : <artifactProof.Component />;
}

export function CanvasProofPanel(): ReactNode {
  return canvasProof === null ? <NotFound /> : <canvasProof.Component />;
}

function NotFound(): ReactNode {
  return <p>404 — Not found</p>;
}
