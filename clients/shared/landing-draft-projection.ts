import type { DraftComposerPortable } from "@traycer/protocol/persistence/draft/schemas";
import { chatRunSettingsStrictSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import type { DisplacedDraftRecovery } from "./landing-send-operations";

export type LandingMirrorSave = {
  /** Present only on a write known to carry no authored change. */
  readonly viewOnly?: true;
  /** The installed portable choice is independent of desktop account preferences. */
  readonly portableSettings?: NonNullable<DraftComposerPortable["runSettings"]>;
  readonly storeId: string;
  readonly revision: number;
  readonly scope: string;
  readonly digest: string;
  readonly outstandingDigest?: string;
  readonly editToken?: string;
  /** Installed view. Older proofs cannot distinguish a close from a new edit. */
  readonly closed?: boolean;
};

function mirrorSave(value: unknown): LandingMirrorSave | null {
  if (
    !value ||
    typeof value !== "object" ||
    !("revision" in value) ||
    !("storeId" in value) ||
    !("scope" in value) ||
    !("digest" in value)
  )
    return null;
  const { revision, storeId, scope, digest } = value;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision <= 0 ||
    typeof storeId !== "string" ||
    typeof scope !== "string" ||
    typeof digest !== "string"
  )
    return null;
  const settings =
    "portableSettings" in value
      ? chatRunSettingsStrictSchemaPreUltracode.safeParse(
          value.portableSettings,
        )
      : null;
  const outstandingDigest =
    "outstandingDigest" in value ? value.outstandingDigest : null;
  return {
    ...("viewOnly" in value && value.viewOnly === true
      ? { viewOnly: true as const }
      : {}),
    ...(settings?.success ? { portableSettings: settings.data } : {}),
    revision,
    storeId,
    scope,
    digest,
    ...("closed" in value && typeof value.closed === "boolean"
      ? { closed: value.closed }
      : {}),
    ...("editToken" in value && typeof value.editToken === "string"
      ? { editToken: value.editToken }
      : {}),
    ...(typeof outstandingDigest === "string" ? { outstandingDigest } : {}),
  };
}

export function parseLandingMirrorSaves(row: Record<string, unknown>) {
  const mirrorBase = mirrorSave(row.mirrorBase);
  const mirrorOutstanding = mirrorSave(row.mirrorOutstanding);
  return {
    ...(mirrorBase && !mirrorBase.outstandingDigest ? { mirrorBase } : {}),
    ...(mirrorOutstanding?.outstandingDigest ? { mirrorOutstanding } : {}),
  };
}

// A folder change needs its own save and sibling identity, but must not
// prevent recovery of the fallback editor document. Once the editor changed,
// keep that fact through later folder changes, even after undo or restart.
// Older opaque IDs conservatively count as editor changes.
const metadataPrefix = "metadata:";

export function hasLandingEditorEdit(editId: string | undefined): boolean {
  return editId !== undefined && !editId.startsWith(metadataPrefix);
}

export function landingMetadataEditId(
  previous: string | undefined,
  next: string,
): string {
  return hasLandingEditorEdit(previous) ? next : metadataPrefix + next;
}

export interface LandingRecoveryUpgrade {
  readonly token: string;
  readonly previousFingerprint: string;
  readonly fingerprint: string;
}

type DraftFields<Draft> = {
  readonly [Key in keyof Omit<Draft, "id" | "ownershipEpoch" | "settings">]?:
    | Draft[Key]
    | null;
};

/**
 * `clearRevision` is the clear of local app state the writing window had
 * applied: main takes no draft's content from before a later clear.
 */
export type LandingDraftProjectionEdit<Draft> =
  | {
      readonly kind: "create";
      readonly draft: Draft;
      readonly clearRevision: number;
      readonly recovery?: DisplacedDraftRecovery;
    }
  | {
      readonly kind: "set";
      readonly draftId: string;
      readonly ownershipEpoch: string | null;
      /** Full edit for the window's own successor if Send overtook this delta. */
      readonly siblingSequence?: number;
      readonly siblingDraft?: Draft;
      readonly fields: DraftFields<Draft>;
      readonly clearRevision: number;
    }
  | {
      readonly kind: "confirm-recovery";
      readonly draftId: string;
      readonly token: string;
      readonly clearRevision: number;
    }
  | {
      readonly kind: "remove";
      readonly draftId: string;
      readonly ownershipEpoch: string | null;
    };
