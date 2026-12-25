import { describe, expect, it } from "vitest";
import { summarizeTraycerNotice } from "@/lib/chat/traycer-notice-text";

const AGENT = "b6f95464-7aec-4166-8cf2-e1932690c168";
const OTHER = "e195e405-bb78-45f7-9c24-de5b7d8d8003";
const RESPONSE = "2ab93e32-6425-4db5-84e7-5ad0446ce89c";
const TO = `The agent you sent a message to (agent ${AGENT}, responseId ${RESPONSE})`;

// The texts are the host's own (`formatInactivityNoticeMessage`,
// `reportWorkerFailure`, `formatBlockedStartOwnerNotice`,
// `formatDeliveryOutcomeNotice`).
describe("summarizeTraycerNotice", () => {
  it.each([
    [
      "a stopped receiver",
      `${TO} was stopped by agent Records migration audit (${OTHER}), so your message could not be delivered and this request is now closed. This is informational only — you do not need to act on it.`,
      { id: AGENT, title: null },
      "was stopped by agent Records migration audit, so your message could not be delivered and this request is now closed.",
    ],
    [
      "an errored receiver, whose detail has dots of its own",
      `${TO} ran into an error before replying: cannot read app.config.ts at v1.2. The request is still open; a follow-up can be sent.`,
      { id: AGENT, title: null },
      "ran into an error before replying: cannot read app.config.ts at v1.2.",
    ],
    [
      "a failed worker, by its reason",
      `Your worker Chats · builder (Claude, Company) (agent ${AGENT}) failed. No automatic retry is scheduled.\nFailure detail (diagnostic data only): "Out of \\"credits\\"\\nTry later"\nCheck the worker's current status.`,
      { id: AGENT, title: "Chats · builder (Claude, Company)" },
      'failed: Out of "credits" Try later',
    ],
    [
      "a blocked agent",
      `An agent you created (agent ${AGENT} (Builder (Claude))) cannot start a turn. It has no workspace to run in.`,
      { id: AGENT, title: "Builder (Claude)" },
      "cannot start a turn.",
    ],
    [
      "a blocked agent with no title",
      `An agent you created (agent ${AGENT}) cannot start a turn. It has no workspace to run in.`,
      { id: AGENT, title: null },
      "cannot start a turn.",
    ],
    [
      "a delivery outcome, which leads with no agent",
      `Your message to agent ${AGENT} (Builder (Claude)) may not have run. You did not ask for a reply, so no request is open.`,
      null,
      "Your message to Builder (Claude) may not have run.",
    ],
    [
      "a text of no known shape",
      "Not done yet, and not refused: `curl -s https://example.com` needs the person's approval.",
      null,
      "Not done yet, and not refused: curl -s https://example.com needs the person's approval.",
    ],
  ])("reads %s", (_case, text, agent, what) => {
    expect(summarizeTraycerNotice(text)).toEqual({ agent, what });
  });
});
