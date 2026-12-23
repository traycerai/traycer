// A release check's refusal. `code` is the failure class a caller maps onto
// its own error codes; `reason` names the check that refused, stable enough to
// record.
export class ReleaseVerifyError extends Error {
  readonly code:
    | "HOST_VERIFY_FAILED"
    | "REGISTRY_UNAVAILABLE"
    | "CONFIG_INVALID";
  readonly reason: string | null;
  readonly details: Record<string, unknown> | null;

  constructor(init: {
    readonly code: ReleaseVerifyError["code"];
    readonly message: string;
    readonly reason: string | null;
    readonly details: Record<string, unknown> | null;
  }) {
    super(init.message);
    this.name = "ReleaseVerifyError";
    this.code = init.code;
    this.reason = init.reason;
    this.details = init.details;
  }
}
