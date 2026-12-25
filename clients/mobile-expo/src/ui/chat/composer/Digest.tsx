import { useState } from "react";
import { LayoutAnimation, Pressable, StyleSheet, View } from "react-native";
import type {
  ChatNotificationDigestRow,
  ChatQueuedNotificationDigestItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";

const ENTITIES: Record<
  NonNullable<ChatNotificationDigestRow["entity"]>["kind"],
  string
> = { task: "Task", chat: "Agent", bot: "Bot" };

/** Notifications waiting for a personal bot, as the bot will read them. */
export function Digest({ item }: { item: ChatQueuedNotificationDigestItem }) {
  const { colors } = useAppearance();
  const [open, setOpen] = useState(false);
  const recent = item.recent ?? [];
  return (
    <View style={styles.rows}>
      {item.attention.length === 0 ? (
        <AppText kind="subhead" tone="muted">
          Nothing needs you
        </AppText>
      ) : (
        item.attention.map((row) => <Row key={row.notificationId} row={row} />)
      )}
      {recent.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          hitSlop={8}
          onPress={() => {
            LayoutAnimation.configureNext(
              LayoutAnimation.Presets.easeInEaseOut,
            );
            setOpen(!open);
          }}
          style={styles.more}
        >
          <Symbol
            name={open ? "chevron.down" : "chevron.right"}
            size={9}
            weight="semibold"
            color={colors.muted}
          />
          <AppText kind="footnote" weight="500" tone="muted">
            {`${recent.length} more`}
          </AppText>
        </Pressable>
      )}
      {open && recent.map((row) => <Row key={row.notificationId} row={row} />)}
      {item.truncated && (
        <AppText kind="caption" tone="muted">
          The rest follows in the next digest
        </AppText>
      )}
    </View>
  );
}

function Row({ row }: { row: ChatNotificationDigestRow }) {
  const { entity } = row;
  return (
    <View accessible style={styles.row}>
      {entity !== null && (
        <AppText
          kind="caption"
          tone="muted"
          numberOfLines={1}
          style={styles.about}
        >
          {entity.title === null
            ? ENTITIES[entity.kind]
            : `${ENTITIES[entity.kind]}: ${entity.title}`}
        </AppText>
      )}
      <AppText
        kind="subhead"
        weight={row.read ? undefined : "500"}
        tone={row.read ? "muted" : undefined}
        numberOfLines={1}
      >
        {row.title}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { gap: 5 },
  row: { gap: 1 },
  about: { flexShrink: 1 },
  more: {
    alignSelf: "flex-start",
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
});
