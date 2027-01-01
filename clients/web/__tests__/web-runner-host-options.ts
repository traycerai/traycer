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
