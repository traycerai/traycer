/**
 * The dev loopback scaffolding a `dev` build bakes: a 127.0.0.1 host entry plus
 * the dev-server endpoint that re-reads its CURRENT pid.json. Shipped builds
 * carry none and discover hosts through the registry.
 */
export interface DevHost {
  /** Dev-server endpoint returning the host's CURRENT pid.json contents. */
  readonly devHostPath: string;
  readonly host: {
    readonly hostId: string;
    readonly label: string;
    readonly kind: "local";
    readonly websocketUrl: string;
    readonly version: string;
    readonly status: "available";
  };
}
