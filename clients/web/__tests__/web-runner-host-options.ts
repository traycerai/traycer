import type { WebRunnerHost } from "../src/web-runner-host";

/** A website host against addresses nothing serves. */
export const WEB_RUNNER_HOST_OPTIONS = {
  signInUrl: "https://traycer.test/sign-in",
  webAppBaseUrl: null,
  authnBaseUrl: "https://authn.traycer.test",
  serverBaseUrl: "https://server.traycer.test",
  relayBaseUrl: "wss://relay.traycer.test/attach",
  poolBaseUrl: "",
  fleetHostIds: null,
  staging: false,
  hostKeyPins: { approve: async () => false, temporary: false },
  sandboxArtifacts: null,
};

export function signInAs(
  host: WebRunnerHost,
  token: string,
  userId: string,
): Promise<unknown> {
  return host.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    { id: userId, email: `${userId}@example.com`, name: userId },
  );
}
