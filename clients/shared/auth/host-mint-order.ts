let drawn = 0;

/**
 * This process's one request clock for host-only token mints, drawn as each
 * authn request is sent: every source and client in the process orders its
 * requests on it. A door's registering answer draws from the same clock to
 * distinguish a mint sent before that answer from one sent after it.
 */
export function drawHostMintOrder(): number {
  drawn += 1;
  return drawn;
}
