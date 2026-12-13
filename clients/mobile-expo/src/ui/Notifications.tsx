import { useEffect, useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";
import type { ComputerClient } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import { age, layout } from "./parts";

type Feed = "attention" | "unreadRecent" | "recent";
interface Notice {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
  epicId: string | null;
  chatId: string | null;
  unread: boolean;
}
export async function loadNotices(
  computer: ComputerClient,
  filter: Feed,
): Promise<Notice[]> {
  const { remote } = computer;
  if (!remote)
    return [
      {
        id: "sample",
        title: "Checkout review",
        body: "The checkout review is ready to read.",
        epicId: "check",
        chatId: "check",
        unread: true,
        updatedAt: Date.now() - 420000,
      },
    ];
  const feeds = {
    attention: { filter: "attention", limit: 50 },
    recent: { filter: "recent", limit: 50 },
    unreadRecent: { filter: "unreadRecent", limit: 50 },
  } as const;
  const page = await remote.session.sendUnary(
    "host.notifications.list",
    feeds[filter],
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
  return page.entries.map((entry) => ({
    id: entry.id,
    updatedAt: entry.updatedAt,
    epicId: entry.epicId,
    chatId: entry.chatId,
    unread: entry.readAt === null,
    ...formatHostNotificationPresentation(entry),
  }));
}
const feeds = ["attention", "unreadRecent", "recent"] as const;
export function Notifications({
  computer,
  open,
}: {
  computer: ComputerClient;
  open: (id: string, chatId: string | null) => void;
}) {
  const { colors } = useAppearance();
  const [filter, setFilter] = useState<Feed>("attention");
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<Notice[]>([]);
  const [status, setStatus] = useState("loading");
  useEffect(() => {
    let active = true;

    void loadNotices(computer, filter).then(
      (rows) => {
        if (active) {
          setItems(rows);
          setStatus("ready");
        }
      },
      () => {
        if (active) setStatus("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [computer, revision, filter]);
  const reload = () => {
    setStatus("loading");
    setRevision((n) => n + 1);
  };
  return (
    <View style={common.fill}>
      <View style={[layout.row, { paddingHorizontal: 14 }]}>
        {feeds.map((f) => (
          <Pressable
            key={f}
            accessibilityRole="tab"
            accessibilityState={{ selected: f === filter }}
            onPress={() => {
              if (f !== filter) {
                setStatus("loading");
                setFilter(f);
              }
            }}
            style={[
              common.action,
              {
                flex: 1,
                borderBottomWidth: 2,
                borderColor: filter === f ? colors.primary : "transparent",
              },
            ]}
          >
            <Text style={{ color: filter === f ? colors.text : colors.muted }}>
              {f === "attention"
                ? "Needs you"
                : f === "unreadRecent"
                  ? "Unread"
                  : "Recent"}
            </Text>
          </Pressable>
        ))}
      </View>
      {status === "loading" ? (
        <Loading label="Loading notifications…" />
      ) : status === "failed" ? (
        <View style={common.center}>
          <Text style={{ color: colors.muted }}>
            Couldn’t load notifications on this computer.
          </Text>
          <Action label="Try again" onPress={reload} />
        </View>
      ) : (
        <FlatList
          data={items}
          refreshing={false}
          onRefresh={reload}
          keyExtractor={(n) => n.id}
          ListEmptyComponent={
            <View style={common.center}>
              <Text style={{ color: colors.muted }}>
                No notifications here.
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole={item.epicId ? "button" : "text"}
              disabled={!item.epicId}
              onPress={() => {
                if (item.epicId) open(item.epicId, item.chatId);
              }}
              style={({ pressed }) => [
                layout.line,
                {
                  padding: 16,
                  backgroundColor: pressed ? colors.surface : colors.background,
                },
              ]}
            >
              <View
                style={{
                  height: 7,
                  width: 7,
                  borderRadius: 4,
                  backgroundColor: item.unread ? colors.notice : "transparent",
                }}
              />
              <View style={common.fill}>
                <Text style={{ fontWeight: "600", color: colors.text }}>
                  {item.title}
                </Text>
                <Text style={[layout.label, { color: colors.muted }]}>
                  {item.body}
                </Text>
              </View>
              <Text style={[layout.sub, { color: colors.muted }]}>
                {age(item.updatedAt)}
              </Text>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}
