import { ENVIRONMENT_STANDING_HEADER } from "@traycer/protocol/host/session-grant-header";
import { relayAttachAddress } from "@traycer/protocol/host-transport/remote/relay-attach-address";
import type { AuthnFetch } from "../auth/authn-fetch";
import { isRecord } from "../auth/refresh-request";
import {
  ATTACH_GRANT_BODY,
  hostRouteUrl,
  hostsApiUrl,
} from "../host-client/registry-addresses";
import type { TimerHandle } from "./timer-handle";

/**
 * A page's way to its computer, begun before the app's files have loaded: the
 * list of computers, a grant for the one used last, and the relay leg that
 * grant opens. The app asks for the same three, one after the other, and is
 * handed what is already on its way. It still decides everything: which
 * computer to dial, whether its keys are admitted, what an answer means. What
 * it does not ask for is dropped.
 *
 * Imports only leaf files: the website's entry bundles this.
 */

/** The app's own limit for either request. */
const REQUEST_TIMEOUT_MS = 10_000;
/** The list: only as good as one the app could have asked for a moment ago. */
const ANSWER_KEPT_MS = 5_000;
/**
 * A relay leg nobody took, and the grant that opened it. A slow computer still
 * loads the app in this time.
 */
const LEG_KEPT_MS = 20_000;

interface EarlyAnswer {
  readonly bearer: string;
  readonly askedAt: number;
  /** `null` when the request failed: the app then sends its own. */
  readonly response: Promise<Response | null>;
}

const answers = new Map<string, EarlyAnswer>();
let leg: { readonly address: string; readonly socket: EarlySocket } | null =
  null;

export function startEarlyConnection(input: {
  readonly authnBaseUrl: string;
  readonly relayAttachUrl: string;
  /** Signs a request to the sign-in server, as the app's own `authnFetch`. */
  readonly send: AuthnFetch;
  readonly bearer: string;
  /** The computer to dial, or `null` to ask for the list alone. */
  readonly hostId: string | null;
}): void {
  const { authnBaseUrl, bearer, hostId } = input;
  const headers = {
    Authorization: `Bearer ${bearer}`,
    Accept: "application/json",
  };
  const ask = (url: string, response: Promise<Response>): EarlyAnswer => {
    const answer = {
      bearer,
      askedAt: Date.now(),
      response: response.then(
        (given) => (given.ok ? given : null),
        () => null,
      ),
    };
    answers.set(url, answer);
    return answer;
  };
  const list = hostsApiUrl(authnBaseUrl);
  ask(
    list,
    fetch(list, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
      redirect: "manual",
    }),
  );
  if (hostId === null) return;
  const address = hostRouteUrl(authnBaseUrl, hostId, "attach-grant");
  // Ended with the answer: a late abort would spoil the kept one.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  const granted = input.send(address, {
    method: "POST",
    headers: {
      ...headers,
      [ENVIRONMENT_STANDING_HEADER]: "1",
      "Content-Type": "application/json",
    },
    body: ATTACH_GRANT_BODY,
    signal: abort.signal,
    redirect: "manual",
  });
  // Handed over only with its leg: a grant alone would be used for a second.
  ask(
    address,
    granted
      .then(async (response) => {
        await openLeg(response, input.relayAttachUrl);
        return response;
      })
      .finally(() => clearTimeout(timer)),
  );
}

async function openLeg(
  response: Response,
  relayAttachUrl: string,
): Promise<void> {
  if (!response.ok) return;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  if (!isRecord(body) || typeof body.grant !== "string") return;
  const address = relayAttachAddress(relayAttachUrl, body.grant);
  leg = { address, socket: new EarlySocket(address) };
}

/**
 * The list asked for early, for every reader of the app's first moments. Each
 * gets a copy of its own.
 */
export function earlyHostList(
  url: string,
  bearer: string,
): Promise<Response | null> | null {
  const answer = answerFor(url, bearer, ANSWER_KEPT_MS);
  return answer === null
    ? null
    : answer.response.then((response) => response?.clone() ?? null);
}

/** The grant asked for early. It opens one leg, so it is handed out once. */
export function takeEarlyGrant(
  url: string,
  bearer: string,
): Promise<Response | null> | null {
  const asked = answers.get(url);
  const answer = answerFor(url, bearer, LEG_KEPT_MS);
  answers.delete(url);
  if (answer === null) {
    // The app opens a leg of its own: this one would stand beside it.
    void asked?.response.then(dropLeg);
    return null;
  }
  return answer.response.then((response) => {
    // Spent with the leg it opened, if that one is gone again.
    if (leg?.socket.isOver() === true) return null;
    leg?.socket.keepOn();
    return response;
  });
}

function dropLeg(): void {
  leg?.socket.drop();
  leg = null;
}

function answerFor(
  url: string,
  bearer: string,
  keptMs: number,
): EarlyAnswer | null {
  const answer = answers.get(url);
  return answer !== undefined &&
    answer.bearer === bearer &&
    Date.now() - answer.askedAt < keptMs
    ? answer
    : null;
}

/** The leg that was opened for this address, or `null` to open one. */
export function takeEarlyLeg(address: string): WebSocket | null {
  if (leg?.address !== address) return null;
  const { socket } = leg;
  leg = null;
  return socket.handOver();
}

/** Keeps what a socket says until somebody listens. */
class EarlySocket {
  private readonly socket: WebSocket;
  private readonly heard: Array<Event | MessageEvent> = [];
  private readonly listener = (event: Event): void => {
    this.heard.push(event);
  };
  private timer: TimerHandle;

  constructor(address: string) {
    this.socket = new WebSocket(address);
    this.socket.binaryType = "arraybuffer";
    for (const type of ["open", "message", "error", "close"])
      this.socket.addEventListener(type, this.listener);
    this.timer = setTimeout(() => this.drop(), LEG_KEPT_MS);
  }

  drop(): void {
    clearTimeout(this.timer);
    this.socket.close(1000, "not-taken");
  }

  /** Its grant was taken: whoever has it needs time to dial. */
  keepOn(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.drop(), LEG_KEPT_MS);
  }

  isOver(): boolean {
    return this.socket.readyState >= WebSocket.CLOSING;
  }

  /** The socket. What it has said is said again once the caller listens. */
  handOver(): WebSocket {
    clearTimeout(this.timer);
    for (const type of ["open", "message", "error", "close"])
      this.socket.removeEventListener(type, this.listener);
    queueMicrotask(() => {
      for (const event of this.heard.splice(0))
        this.socket.dispatchEvent(sameEvent(event));
    });
    return this.socket;
  }
}

/** An event can be dispatched once, so the second time takes a copy. */
function sameEvent(event: Event): Event {
  if (event instanceof MessageEvent)
    return new MessageEvent("message", { data: event.data });
  if (event instanceof CloseEvent) {
    const { code, reason, wasClean } = event;
    return new CloseEvent("close", { code, reason, wasClean });
  }
  return new Event(event.type);
}
