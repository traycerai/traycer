/** The latest receipt for one account in a desktop preference directory. */
export interface RendererAccountRetirement {
  readonly accountHash: string;
  readonly id: string;
}

export interface RendererAccountRetirementStatus extends RendererAccountRetirement {
  readonly emailHashes: readonly string[];
  readonly pending: boolean;
  /**
   * The credentials file names this account again, saved after this receipt:
   * the account came back, so what it keeps on the device is its own.
   */
  readonly returned: boolean;
}
