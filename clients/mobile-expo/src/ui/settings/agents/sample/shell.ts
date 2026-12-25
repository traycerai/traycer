import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { runnerHost } from "../../../auth/session";
import { sampleCloudUrl, sampleTransport } from "./cloud";

/** The sample's computers ask for no token, so there is none to keep. */
const hostTokens: HostTokenSource = {
  current: () => null,
  loaded: () => true,
  whenLoaded: () => Promise.resolve(),
  heldFor: () => new Map(),
  obtain: () => Promise.resolve({ kind: "no-sign-in" }),
  lastFailureOf: () => null,
  renew: () => Promise.resolve({ kind: "no-sign-in" }),
  adopt: () => Promise.resolve(false),
  forgetUser: () => Promise.resolve(),
  era: () => 0,
  signInKey: () => null,
  signInEndsAt: () => null,
  bindSignIn: () => undefined,
  bindSignInSync: () => undefined,
  subscribe: () => () => undefined,
};

const own: Partial<IRunnerHost> = {
  authnBaseUrl: sampleCloudUrl,
  signInUrl: sampleCloudUrl,
  relayBaseUrl: "",
  poolBaseUrl: "",
  environmentTransport: sampleTransport,
  hostTokens,
};

/** What the phone itself does, with no account and no server. */
const phone: ReadonlySet<string> = new Set<keyof IRunnerHost>([
  "selectionAuthority",
  "hasLocalHost",
  "getLastKnownLocalHostId",
  "fleetHoldsListing",
  "openExternalLink",
  "onLocalHostChange",
  "onLocalHostUnresponsive",
  "onSystemResumed",
  "onSystemSuspended",
  "onNetworkPathChanged",
  "haptics",
  "canCopyImages",
]);

/**
 * The phone's shell as the sample's Settings sees it. Whatever would reach a
 * server or the saved sign-in is refused here.
 */
export const sampleShell: IRunnerHost = new Proxy<IRunnerHost>(runnerHost, {
  get(shell, name) {
    if (typeof name === "symbol") return undefined;
    if (name in own) return Reflect.get(own, name);
    const value: unknown = Reflect.get(shell, name, shell);
    if (phone.has(name))
      return typeof value === "function" ? value.bind(shell) : value;
    if (typeof value === "function")
      return () => {
        throw new Error("The sample can’t do this.");
      };
    // Nothing else the shell has belongs to the sample.
    return typeof value === "object" ? null : value;
  },
});
