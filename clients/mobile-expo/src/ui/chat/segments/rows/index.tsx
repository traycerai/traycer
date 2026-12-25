import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { CardSegment, QuietLine } from "../cards";
import type { ListItem } from "../items";
import { AgentMessage, TurnFooter, WorkingRow, WorkItem } from "../work";
import { AnswerRow } from "./AnswerRow";
import { FoldRow, NewRow, TimeRow } from "./Dividers";
import { NoticeRow, SystemRow } from "./Notices";
import { PersonRow } from "./PersonRow";
import { PlaceholderRow } from "./PlaceholderRow";
import { ProseRow, ReplyRow } from "./ReplyRow";
import { SetupRow } from "./SetupRow";

/** Every kind of item the list holds, each to the component that draws it. */
export const Row = memo(function Row({ item }: { item: ListItem }) {
  switch (item.kind) {
    case "person":
      return <PersonRow item={item} />;
    case "reply":
      return <ReplyRow item={item} />;
    case "prose":
      return <ProseRow item={item} />;
    case "card":
      return (
        <View style={styles.card}>
          <CardSegment segment={item.segment} turn={item.turn} />
        </View>
      );
    case "work":
      return <WorkItem item={item.item} turn={item.turn} />;
    case "notice":
      return <NoticeRow item={item} />;
    case "exchange":
      return <QuietLine item={item.message} />;
    case "agent-message":
    case "traycer-notices":
      return <AgentMessage message={item.message} />;
    case "answer":
      return <AnswerRow item={item} />;
    case "system":
      return <SystemRow message={item.message} />;
    case "footer":
      return <TurnFooter message={item.message} />;
    case "running":
      return <WorkingRow message={item.message} />;
    case "time":
      return <TimeRow at={item.at} />;
    case "new":
      return <NewRow />;
    case "fold":
      return <FoldRow item={item} />;
    case "setup":
      return <SetupRow />;
    case "placeholder":
      return <PlaceholderRow item={item} />;
  }
});

const styles = StyleSheet.create({
  card: { marginTop: 10 },
});
