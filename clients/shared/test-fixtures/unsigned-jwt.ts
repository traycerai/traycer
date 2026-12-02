import { Buffer } from "node:buffer";

/** A JWT carrying `claims`, shaped as authn issues sign-ins and host-only tokens, unsigned. */
export function unsignedJwt(claims: Record<string, unknown>): string {
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}
