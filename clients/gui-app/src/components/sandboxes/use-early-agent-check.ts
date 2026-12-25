import { useEffect, useRef, useState } from "react";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import type { RequestedAgentReadiness } from "@/lib/sandboxes/pending-sandbox-send";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";

/** How long a sandbox can go on answering what its last check of an agent found. */
const AGENT_CHECK_KEPT_MS = 30_000;

/**
 * Whether to ask the sandbox for its agents while its settings still apply, so
 * a new chat's message finds the answer there at the hand-off.
 */
export function useAsksAgentsEarly(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
): boolean {
  // `null` until this window's first handshake with the sandbox.
  const connected =
    useHostMethodSchemaVersion(
      stage?.createdHostId ?? null,
      "agent.gui.listHarnesses",
    ) !== null;
  return (
    connected &&
    send.request.kind === "chat" &&
    stage?.phase === "creating" &&
    stage.step === "applying" &&
    stage.failure === null
  );
}

/**
 * The agent's readiness once an early answer may stand in for it. Anything but
 * "ready" is asked again at the hand-off, and only that answer can refuse.
 * "Cannot run there" waits longer, while it may only repeat the early check: a
 * setup script can have installed the agent since.
 */
export function useReadinessAfterEarlyCheck(input: {
  readonly readiness: RequestedAgentReadiness | null;
  readonly early: boolean;
  /** Whether a read of the agents is out now. */
  readonly asking: boolean;
  /** When the agents were last answered; 0 before the first answer. */
  readonly answeredAt: number;
  /** Asks now, in place of a read already out. */
  readonly askAgain: () => Promise<unknown>;
}): RequestedAgentReadiness | null {
  const { readiness, early, asking, answeredAt, askAgain } = input;
  const [earlyAnswerAt, setEarlyAnswerAt] = useState(0);
  // A read sent early can answer after the hand-off: it is still an early one.
  const [earlyReadOut, setEarlyReadOut] = useState(false);
  if (early && asking && !earlyReadOut) setEarlyReadOut(true);
  if ((early || earlyReadOut) && answeredAt > earlyAnswerAt)
    setEarlyAnswerAt(answeredAt);
  if (earlyReadOut && !asking) setEarlyReadOut(false);
  const askedAgain = useRef(false);
  const unsettled =
    earlyAnswerAt > 0 && readiness !== null && readiness.kind !== "ready";
  // Asking again replaces a read still out, so the next answer is a new one.
  if (unsettled && earlyReadOut) setEarlyReadOut(false);
  useEffect(() => {
    if (!unsettled || askedAgain.current) return;
    askedAgain.current = true;
    void askAgain();
  }, [unsettled, askAgain]);
  if (!unsettled) return readiness;
  const keptMs = readiness.kind === "unusable" ? AGENT_CHECK_KEPT_MS : 0;
  return answeredAt <= earlyAnswerAt + keptMs ? { kind: "waiting" } : readiness;
}
