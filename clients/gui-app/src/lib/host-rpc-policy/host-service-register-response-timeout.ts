import { HOST_START_ADOPTION_ACK_WAIT_MS } from "@traycer-clients/shared/host-start-adoption/spawn-edge-bounds";

/**
 * How long the GUI waits for a `host.service.register` response frame.
 *
 * The host runs `traycer host service install`, which waits up to
 * `HOST_START_ADOPTION_ACK_WAIT_MS` (76 s) for the OS service's start before
 * answering `ok` or returning the CLI's own refusal. The host bounds that CLI
 * run with `HOST_REGISTER_CLI_RUNTIME_MS` (76 s + 20 s = 96 s), after which it
 * answers `cli-failed`. Under the transport's 30 s default budget the client
 * gave up before the CLI finished and showed "Lost contact … it is probably
 * restarting" on a live, slow start.
 *
 *   76 s   `HOST_START_ADOPTION_ACK_WAIT_MS`, the CLI's service-start wait
 *  + 20 s  the host's margin for the CLI's start and work around the wait
 *  + 30 s  the transport's ordinary response budget for work around the run
 *  = 126 s
 *
 * An older host still ends the CLI at 60 s and answers `cli-failed` well
 * inside this budget, so the longer wait settles identically there. A dropped
 * connection still rejects at once through the transport.
 *
 * Must equal the `joinResponseTimeoutMs` declared for `host.service.register`
 * in `host-method-policy-table.ts` - the host client refuses any other value -
 * and the caller has to pass it through `useHostMutationWithResponseTimeout`.
 */
export const HOST_SERVICE_REGISTER_RESPONSE_TIMEOUT_MS =
  HOST_START_ADOPTION_ACK_WAIT_MS + 20_000 + 30_000;
