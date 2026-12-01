type DraftFields<Draft> = {
  readonly [Key in keyof Omit<Draft, "id" | "ownershipEpoch" | "settings">]?:
    | Draft[Key]
    | null;
};

export type LandingDraftProjectionEdit<Draft> =
  | { readonly kind: "create"; readonly draft: Draft }
  | {
      readonly kind: "set";
      readonly draftId: string;
      readonly ownershipEpoch: string | null;
      readonly fields: DraftFields<Draft>;
    }
  | {
      readonly kind: "remove";
      readonly draftId: string;
      readonly ownershipEpoch: string | null;
    };
