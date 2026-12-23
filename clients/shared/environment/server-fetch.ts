export type ServerFetch = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string | null | undefined;
    readonly signal: AbortSignal;
    readonly redirect: "manual";
  },
) => Promise<Response>;

// Resolve fetch at call time so the phone's manual-redirect bridge handles it.
export const fetchServer: ServerFetch = (url, init) => fetch(url, init);
