import {
  CATALOG_STREAM_METHOD,
  catalogServerFrameSchema,
  type CatalogOpenRequest,
} from "@traycer/protocol/host/catalog-stream";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IStreamClient } from "./i-stream-client";

export function subscribeCatalog(
  client: Pick<IStreamClient<HostStreamRpcRegistry>, "subscribe">,
  request: CatalogOpenRequest,
  invalidate: () => void,
): () => void {
  const session = client.subscribe(CATALOG_STREAM_METHOD, request);
  let closed = false;
  session.onServerFrame((envelope, binary) => {
    if (closed || binary !== null) return;
    const parsed = catalogServerFrameSchema.safeParse(envelope);
    if (parsed.success && parsed.data.kind === "invalidate") invalidate();
  });
  return () => {
    closed = true;
    session.close();
  };
}
