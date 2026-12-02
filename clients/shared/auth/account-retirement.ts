/** The latest receipt for one account in a desktop preference directory. */
export interface RendererAccountRetirement {
  readonly accountHash: string;
  readonly id: string;
}

/**
 * The sign-in a bearer belongs to: the id of its account's latest sign-out
 * receipt while that bearer was on disk, `null` when the account had none.
 * A rotation keeps it. A sign-out followed by a new sign-in of the same
 * account moves it, whenever the window hears that receipt.
 */
export interface SignInRetirementKey {
  readonly priorReceiptId: string | null;
}

export interface RendererAccountRetirementStatus extends RendererAccountRetirement {
  readonly emailHashes: readonly string[];
  readonly pending: boolean;
}
