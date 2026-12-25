import { StyleSheet, View } from "react-native";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { formatMessageTime } from "@/lib/relative-time";
import { CardButton, commit, Why } from "./kit";
import type { RequestSession } from "./session";

type AnyRequest = Omit<RequestSession<ChatRequest["kind"]>, "live">;

/** Only the owner can end the running turn to deliver an answer sooner. */
export function InterruptNow({
  requestId,
  request,
}: {
  requestId: string;
  request: AnyRequest;
}) {
  if (
    !request.running ||
    !request.isOwner ||
    !request.supported ||
    request.interruptRefused
  )
    return null;
  return (
    <CardButton
      label="Interrupt now"
      look="secondary"
      symbol={null}
      busy={request.interrupting}
      disabled={false}
      press={() => {
        commit();
        request.session?.store.getState().interruptRequestNow(requestId);
      }}
    />
  );
}

/** A settled request the agent has not been told about yet. */
export function Undelivered({
  requestId,
  undelivered,
  request,
}: {
  requestId: string;
  undelivered: boolean;
  request: AnyRequest;
}) {
  if (!undelivered || !request.running) return null;
  return (
    <View style={styles.notice}>
      <Why>The agent gets this when it finishes its current step.</Why>
      <InterruptNow requestId={requestId} request={request} />
    </View>
  );
}

/** The detailed view's facts: who settled it, and when the agent was told. */
export function SettledFacts({
  settlement,
  isOwner,
  ownerName,
  toldAt,
}: {
  settlement: ChatRequestSettlement;
  isOwner: boolean;
  ownerName: string | null;
  toldAt: number | null;
}) {
  const now = Date.now();
  const decided = formatMessageTime(settlement.at, now);
  const told = toldAt === null ? null : formatMessageTime(toldAt, now);
  const who = {
    owner: isOwner ? "You" : (ownerName ?? "The chat owner"),
    member: "A teammate",
    agent: "The agent",
    host: "Traycer",
  }[settlement.by];
  return (
    <View>
      {settlement.outcome === "answeredInChat" ? null : (
        <Why>{`Decided by ${who}, ${decided}`}</Why>
      )}
      {told === null || told === decided ? null : (
        <Why>{`Agent told ${told}`}</Why>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ notice: { gap: 10, paddingBottom: 12 } });
