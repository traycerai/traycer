import type {
  ConnectorAttemptRecord,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";

export interface ConnectorReturnRunner<T extends IRunnerHost> {
  readonly runner: T;
  /** The addresses given to the browser, in order. */
  readonly opened: () => readonly string[];
  readonly breakBrowser: () => void;
  /** The ids of the attempts the app has saved. */
  readonly attempts: () => readonly string[];
  readonly deliver: (delivery: ConnectorReturnDelivery) => void;
}

/** `base` with a browser and a way back, as the desktop app has them. */
export function withConnectorReturns<T extends IRunnerHost>(
  base: T,
): ConnectorReturnRunner<T> {
  const saved = new Map<string, ConnectorAttemptRecord>();
  const store: ConnectorReturnStore = {
    save: (_scope, record) => {
      saved.set(record.attemptId, record);
      return Promise.resolve();
    },
    remove: (_scope, attemptId) => {
      saved.delete(attemptId);
      return Promise.resolve();
    },
    restore: () => Promise.resolve([...saved.values()]),
  };
  const opened: string[] = [];
  let browserOpens = true;
  const deliveries = new Set<(delivery: ConnectorReturnDelivery) => void>();
  const runner = new Proxy<T>(base, {
    get(target, property) {
      switch (property) {
        case "connectorReturnStore":
          return store;
        case "connectorReturnScheme":
          return "traycer-dev";
        case "onConnectorReturn":
          return (handler: (delivery: ConnectorReturnDelivery) => void) => {
            deliveries.add(handler);
            return { dispose: () => void deliveries.delete(handler) };
          };
        case "openExternalLink":
          return (url: string): Promise<void> => {
            if (!browserOpens)
              return Promise.reject(new Error("The browser did not open."));
            opened.push(url);
            return Promise.resolve();
          };
        default: {
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function"
            ? (...given: readonly unknown[]): unknown =>
                Reflect.apply(value, target, given)
            : value;
        }
      }
    },
  });
  return {
    runner,
    opened: () => [...opened],
    breakBrowser: () => {
      browserOpens = false;
    },
    attempts: () => [...saved.keys()],
    deliver: (delivery) => {
      for (const handler of deliveries) handler(delivery);
    },
  };
}
