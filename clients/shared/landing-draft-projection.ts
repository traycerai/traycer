import type { DisplacedDraftRecovery } from "./landing-send-operations";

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
