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

/** The attempts the app has saved, as they outlast its page. */
export interface KeptAttempts {
  /** Those an earlier opening of the page left. */
  readonly begun: readonly ConnectorAttemptRecord[];
  readonly keep: (records: readonly ConnectorAttemptRecord[]) => void;
}

/** Nothing outlasts the page. */
export const NO_KEPT_ATTEMPTS: KeptAttempts = {
  begun: [],
  keep: () => undefined,
};

/** `base` with a browser and a way back, as the desktop app has them. */
export function withConnectorReturns<T extends IRunnerHost>(
  base: T,
  { begun, keep }: KeptAttempts,
): ConnectorReturnRunner<T> {
  const saved = new Map<string, ConnectorAttemptRecord>(
    begun.map((record) => [record.attemptId, record]),
  );
  const store: ConnectorReturnStore = {
    save: (_scope, record) => {
      saved.set(record.attemptId, record);
      keep([...saved.values()]);
      return Promise.resolve();
    },
    remove: (_scope, attemptId) => {
      saved.delete(attemptId);
      keep([...saved.values()]);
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
