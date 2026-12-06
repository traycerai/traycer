export type PersonalLeaveAccountState =
  | { readonly kind: "skip" }
  | {
      readonly kind: "signed-in";
      readonly admissionId: string;
      /** This sheet's own claim on the admission; null only from a host without login ownership. */
      readonly holderId: string | null;
    }
  | {
      readonly kind: "account-mismatch" | "account-unproven";
    };

export type PersonalLeaveAccountStates = ReadonlyMap<
  string,
  PersonalLeaveAccountState
>;

export function personalLeaveAddress(row: {
  readonly providerId: string;
  readonly profileId: string;
}): string {
  return JSON.stringify([row.providerId, row.profileId]);
}
