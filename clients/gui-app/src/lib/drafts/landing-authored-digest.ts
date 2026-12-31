import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import type { DraftWrite } from "@traycer/protocol/host";
import {
  emptyLandingDraftWorkspaceSnapshot,
  landingDocumentWorkspace,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  landingTarget,
  workspaceSnapshotOrNull,
  portableComposerFromLocal,
  runSettingsFromDraftEcho,
} from "./draft-write-codec";

type AuthoredLanding = Pick<
  Extract<DraftWrite, { kind: "landing" }>,
  "target" | "workspace" | "portable"
>;

// A later revision or timestamp alone may still describe exactly what was
// submitted. Compare all authored fields, excluding caret and tab state.
type LegacyLanding = Partial<Omit<AuthoredLanding, "portable">> & {
  portable: Partial<AuthoredLanding["portable"]>;
};
function authoredFields({ target, workspace, portable }: LegacyLanding) {
  const { content, runSettings, composerMode, blobHashes } = portable;
  return {
    target,
    workspace,
    content,
    runSettings,
    composerMode,
    blobHashes,
  };
}

export function completeLandingContent(row: LegacyLanding) {
  return Object.values(authoredFields(row)).every(
    (field) => field !== undefined,
  );
}

export function landingAuthoredDigest(row: AuthoredLanding): string {
  const fields = authoredFields(row);
  return canonicalJsonSha256({
    ...fields,
    workspace: fields.workspace ?? emptyLandingDraftWorkspaceSnapshot(),
  });
}

export function landingWriteSettings(row: LandingDraftTab) {
  const settings = row.mirrorBase?.portableSettings;
  return settings ? runSettingsFromDraftEcho(settings, null) : row.settings;
}

export function localLandingAuthoredDigest(row: LandingDraftTab): string {
  return landingAuthoredDigest({
    target: landingTarget(),
    workspace: workspaceSnapshotOrNull(landingDocumentWorkspace(row)),
    portable: portableComposerFromLocal({
      content: row.content,
      runSettings: landingWriteSettings(row),
      selection: null,
      closed: row.closed,
    }),
  });
}
