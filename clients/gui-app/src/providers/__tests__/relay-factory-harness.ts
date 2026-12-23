import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
} from "@traycer-clients/shared/host-transport/ws-stream-factory";

/** Pool endpoint configured on `WatchRunnerHost`; tests drive pool presence directly. */
export const WATCH_POOL_BASE_URL = "wss://pool.test/v1/session";

function parkedPoolSocket(): StreamWebSocketLike {
  return {
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send: () => undefined,
    close: () => undefined,
  };
}

/**
 * Where the mocked relay socket factory delegates. It holds nothing else, so a
 * `vi.mock` factory can import it without loading the module under mock.
 */
export const relayFactoryHarness: { delegate: IStreamWebSocketFactory | null } =
  { delegate: null };

/**
 * Routes remote-computer relay dials to `relayFactoryHarness.delegate` while
 * keeping `WatchRunnerHost`'s immediate pool dial parked off the fake relay.
 */
export function createRelayHarnessSocketFactory(
  original: IStreamWebSocketFactory,
): IStreamWebSocketFactory {
  return {
    create: (url, priority) => {
      if (url.startsWith(WATCH_POOL_BASE_URL)) {
        return parkedPoolSocket();
      }
      const delegate = relayFactoryHarness.delegate;
      return delegate === null
        ? original.create(url, priority)
        : delegate.create(url, priority);
    },
  };
}
