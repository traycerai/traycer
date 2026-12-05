import { createWhatwgWebSocketFactory } from "../../../../shared/host-transport/whatwg-ws-factory";
import { createWhatwgStreamWebSocketFactory } from "../../../../shared/host-transport/whatwg-stream-ws-factory";

/** Route CLI local factories through the calling test's scripted sockets. */
export const scriptedLocalWebSocketFactories = {
  createCliWebSocketFactory: createWhatwgWebSocketFactory,
  createCliLocalStreamWebSocketFactory: createWhatwgStreamWebSocketFactory,
};
