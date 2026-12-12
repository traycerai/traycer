import type {
  BotConnectorSettingsAnswer,
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  useBotConnectorSettingsClient,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useAuthStore } from "@/stores/auth/auth-store";

/** A call to a bot's connector settings that did not answer `ok`. */
export class BotConnectorSettingsError extends Error {
  readonly failure: BotConnectorSettingsFailure;

  constructor(failure: BotConnectorSettingsFailure) {
    super(`bot connector settings: ${failure.kind}`);
    this.name = "BotConnectorSettingsError";
    this.failure = failure;
  }
}

/** Only an outage is worth asking again; every other answer is the server's decision. */
export function retryBotConnectorRead(
  failureCount: number,
  error: Error,
): boolean {
  return (
    failureCount < 2 &&
    (!(error instanceof BotConnectorSettingsError) ||
      error.failure.kind === "unavailable")
  );
}

/** Answers every call as signed out; what a read holds while no client exists. */
const SIGNED_OUT_CLIENT: BotConnectorSettingsClient = {
  signIn: () => null,
  send: () => Promise.resolve({ kind: "unauthorized" }),
};

/** The signed-in viewer and the client their reads go through. */
export interface BotConnectorViewer {
  readonly client: BotConnectorSettingsClient;
  readonly userId: string | null;
  /** The client's sign-in as of this render; null while signed out. */
  readonly signIn: BotConnectorSignIn | null;
  /** Whether a read may be sent now. */
  readonly ready: boolean;
}

export function useBotConnectorViewer(): BotConnectorViewer {
  const client = useBotConnectorSettingsClient();
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const live = client ?? SIGNED_OUT_CLIENT;
  return {
    client: live,
    userId,
    signIn: live.signIn(),
    ready: client !== null && signedIn && userId !== null,
  };
}

/** The `ok` answer of a call, narrowed to the op it was for. */
type AnswerFor<Request extends BotConnectorSettingsRequest> = Extract<
  BotConnectorSettingsAnswer,
  { readonly op: Request["op"] }
>;

/**
 * Sends one call and answers its `ok` body; any other answer throws a
 * {@link BotConnectorSettingsError}. A write names the sign-in it was made
 * under (`origin`) and is not sent under any other; a read names none.
 */
export async function sendBotConnectorCall<
  Request extends BotConnectorSettingsRequest,
>(
  client: BotConnectorSettingsClient,
  request: Request,
  origin: BotConnectorSignIn | null,
): Promise<AnswerFor<Request>> {
  const result = await client.send(request, origin);
  if (result.kind !== "ok") throw new BotConnectorSettingsError(result);
  const answer = result.answer;
  if (!isAnswerFor(answer, request)) {
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  }
  return answer;
}

function isAnswerFor<Request extends BotConnectorSettingsRequest>(
  answer: BotConnectorSettingsAnswer,
  request: Request,
): answer is AnswerFor<Request> {
  return answer.op === request.op;
}
