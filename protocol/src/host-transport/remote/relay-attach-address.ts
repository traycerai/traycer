/** The address of a first leg: the grant, and that this client can be parked. */
export function relayAttachAddress(
  attachBaseUrl: string,
  grantJws: string,
): string {
  const separator = attachBaseUrl.includes("?") ? "&" : "?";
  return `${attachBaseUrl}${separator}grant=${encodeURIComponent(grantJws)}&park=1`;
}
