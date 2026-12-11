import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";

/**
 * Where the mocked relay socket factory delegates. It holds nothing else, so a
 * `vi.mock` factory can import it without loading the module under mock.
 */
export const relayFactoryHarness: { delegate: IStreamWebSocketFactory | null } =
  { delegate: null };
