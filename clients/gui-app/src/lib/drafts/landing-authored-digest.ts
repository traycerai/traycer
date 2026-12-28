import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import type { DraftWrite } from "@traycer/protocol/host";
import {
  emptyLandingDraftWorkspaceSnapshot,
  landingDocumentWorkspace,
  type LandingDraftTab,
  type LandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import { landingTarget, portableComposerFromLocal } from "./draft-write-codec";

type AuthoredLanding = Pick<
  Extract<DraftWrite, { kind: "landing" }>,
  "target" | "portable"
> & { readonly workspace: LandingDraftWorkspaceSnapshot | null };

// A later revision or timestamp alone may still describe exactly what was
// submitted. Compare all authored fields, excluding caret and tab state.
export function landingAuthoredDigest({
  target,
  workspace,
  portable,
}: AuthoredLanding): string {
  const { content, runSettings, composerMode, blobHashes } = portable;
  return canonicalJsonSha256({
    target,
    workspace: workspace ?? emptyLandingDraftWorkspaceSnapshot(),
    content,
    runSettings,
    composerMode,
    blobHashes,
  });
}

export function localLandingAuthoredDigest(row: LandingDraftTab): string {
  return landingAuthoredDigest({
    target: landingTarget(),
    workspace: landingDocumentWorkspace(row),
    portable: portableComposerFromLocal({
      content: row.content,
      runSettings: row.settings,
      selection: null,
      closed: row.closed,
    }),
  });
}
