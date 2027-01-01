// The starter page's script. The app keeps this page open, hidden, on an
// artifact's own address for as long as the artifact is shown. It registers
// the worker that serves the artifact's files, brings it back when the browser
// throws it away, and hands it the app's channels. `vite/artifact-pages.ts`
// builds this entry alone, into one classic script.

import {
  readArtifactPagesMessage,
  type PortMessage,
  type StarterMessage,
} from "./messages";

/** Set by the build, so no message or address can name another app. */
declare const __ARTIFACT_PAGES_APP_ORIGIN__: string;

const REGISTER_ATTEMPTS = 3;
const REGISTER_ATTEMPT_MS = 3_000;

function runStarter(): void {
  const app = window.parent;
  const tellApp = (message: StarterMessage): void => {
    app.postMessage(message, __ARTIFACT_PAGES_APP_ORIGIN__);
  };

  if (!("serviceWorker" in navigator)) {
    tellApp({ kind: "starter-failed", reason: "unsupported" });
    return;
  }
  const workers = navigator.serviceWorker;
  // Every board of a canvas is a mount of its own, all on this one address.
  const mounts = new Set<string>();

  const registerWorker = async (): Promise<ServiceWorker> => {
    const registration = await workers.register("worker.js", {
      scope: "/",
      updateViaCache: "none",
    });
    const worker =
      registration.active ?? registration.waiting ?? registration.installing;
    if (worker === null) throw new Error("The registration has no worker");
    await new Promise<void>((resolve, reject) => {
      const settle = (): void => {
        if (worker.state === "activated") resolve();
        else if (worker.state === "redundant")
          reject(new Error("The worker was thrown away while starting"));
      };
      worker.addEventListener("statechange", settle);
      settle();
    });
    return worker;
  };

  const withinAttempt = (
    pending: Promise<ServiceWorker>,
  ): Promise<ServiceWorker> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("The worker did not start in time")),
        REGISTER_ATTEMPT_MS,
      );
      pending.then(resolve, reject).finally(() => clearTimeout(timer));
    });

  const startWorker = async (attempt: number): Promise<ServiceWorker> => {
    try {
      return await withinAttempt(registerWorker());
    } catch (error) {
      if (attempt === REGISTER_ATTEMPTS) throw error;
      return startWorker(attempt + 1);
    }
  };

  let starting = false;
  const start = async (): Promise<void> => {
    if (starting) return;
    starting = true;
    try {
      const worker = await startWorker(1);
      // Safari deletes the worker of a site the person never tapped, with its
      // page still open, about 5 seconds after the first artifact opens.
      worker.addEventListener("statechange", () => {
        if (worker.state === "redundant") void start();
      });
      tellApp({ kind: "starter-ready" });
    } catch (error) {
      // With third-party cookies blocked a browser has the API and refuses to
      // register, every time: Chrome with `NotSupportedError`, Firefox with
      // `SecurityError`. A script served as the wrong type is a `SecurityError`
      // too, and no retry fixes that; the deploy check is what catches it.
      // Anything else may pass on a retry.
      const denied =
        error instanceof DOMException &&
        (error.name === "NotSupportedError" || error.name === "SecurityError");
      // The app hears only the kind, so the name stays here for whoever looks.
      console.warn("[artifact-pages] the worker did not start", error);
      tellApp({
        kind: "starter-failed",
        reason: denied ? "unsupported" : "failed",
      });
    } finally {
      starting = false;
    }
  };

  const passPort = async (
    message: PortMessage,
    port: MessagePort,
  ): Promise<void> => {
    mounts.add(message.mountId);
    const registration = await workers.getRegistration("/");
    const worker = registration?.active ?? null;
    // Without a worker the channel is dropped: the app makes a new one for
    // each of its mounts on the next `starter-ready`.
    if (worker === null) await start();
    else worker.postMessage(message, [port]);
  };

  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.source !== app || event.origin !== __ARTIFACT_PAGES_APP_ORIGIN__)
      return;
    const message = readArtifactPagesMessage(event.data);
    if (message?.kind !== "port" || event.ports.length !== 1) return;
    void passPort(message, event.ports[0]);
  });

  workers.addEventListener("message", (event: MessageEvent<unknown>) => {
    const message = readArtifactPagesMessage(event.data);
    if (message?.kind !== "port-adopted" && message?.kind !== "need-port")
      return;
    if (mounts.has(message.mountId)) tellApp(message);
  });

  void start();
}

runStarter();
