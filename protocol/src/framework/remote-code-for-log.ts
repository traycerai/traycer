import { isRpcErrorCode } from "./versioned-rpc-types";

/** Every code a host sends beside an error is written like this. */
const CODE_SHAPE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * A code the other end of a connection sent, as a log line may carry it: the
 * code itself when it is a known RPC code or has the shape of a code, and
 * `OTHER` for anything else.
 *
 * The wire types a code as an open string, so it can hold any text. The shape
 * is checked rather than a list of codes, because a newer host sends codes
 * this build does not know, and those are the ones worth reading in a log.
 * The text beside a code is never logged: a line gives its length instead.
 */
export function remoteCodeForLog(code: string): string {
  return isRpcErrorCode(code) || CODE_SHAPE.test(code) ? code : "OTHER";
}
