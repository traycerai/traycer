/**
 * Platform-agnostic URI callback service for OAuth/auth redirects.
 * Implementations: VS Code UriHandler, CLI local HTTP server, etc.
 */
export interface IUriCallbackService {
  onUriCallback(handler: (uri: string) => void): Disposable;
  getUriScheme(): string;
}

export interface Disposable {
  dispose(): void;
}

/** The subscription to something that never happens in this shell. */
export function disposable(): Disposable {
  return { dispose: () => undefined };
}

export function addHandler<Handler>(
  handlers: Set<Handler>,
  handler: Handler,
): Disposable {
  handlers.add(handler);
  return {
    dispose: () => {
      handlers.delete(handler);
    },
  };
}
