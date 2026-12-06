import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  verifyMldsa65 as verifyMldsa65WithFallback,
  type Mldsa65Fallback,
} from "@traycer-clients/shared/release-verify/mldsa65";
import { toCliError } from "./release-verify-error";

// The bundled pure-JavaScript ML-DSA-65, for a Node whose crypto has none.
// The packaged CLI embeds a Node that has it, so its build compiles this
// verifier out (see `scripts/build-cli-sea.cjs`).
export function cliMldsa65Fallback(): Mldsa65Fallback | null {
  if (process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK !== "0") {
    return ml_dsa65.verify;
  }
  return null;
}

export function verifyMldsa65(
  publicKey: Buffer,
  message: Buffer,
  signature: Buffer,
): boolean {
  try {
    return verifyMldsa65WithFallback(
      publicKey,
      message,
      signature,
      cliMldsa65Fallback(),
    );
  } catch (error) {
    throw toCliError(error);
  }
}
