import { authnFetch } from "../auth/authn-fetch";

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

// Some of these calls go to the sign-in server. `authnFetch` resolves fetch at
// call time, so the phone's manual-redirect bridge handles it.
export const fetchServer: ServerFetch = (url, init) => authnFetch(url, init);
