import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { formatBotAttribution } from "@/lib/task-move/task-move-dependencies";
import type { MoveOverview } from "@/lib/task-move/task-move-overview";
import { AppText, type Tone } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { Group, Row } from "../../shell/rows";
import { Busy } from "./parts";
import type { Review } from "./reads";
import { useReview } from "./use-review";

type Setup = MoveOverview["setup"];
type Binding = Setup["slackImpacts"][number];

interface SetupRow {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly state: string;
  readonly tone: Tone;
}

function bindingState(row: Binding): string {
  if (row.outcome === "keeps_running") return "Keeps running";
  return row.outcome === "may_pause" ? "May pause" : "Will pause";
}
function slackNote(row: Binding): string | null {
  if (row.outcome === "keeps_running") return null;
  if (row.canConnectToPrevent) return "May pause unless connected before move";
  return row.outcome === "may_pause"
    ? "Re-links on move unless a thread conflicts"
    : "Recreate in Bot Settings after move";
}
function otherNote(row: Binding): string | null {
  if (row.outcome === "keeps_running") return null;
  return row.outcome === "may_pause"
    ? "Re-links if workspace matches; otherwise pauses"
    : "Recreate in Bot Settings after move";
}
function joined(...parts: readonly (string | null)[]): string {
  return parts.filter((part) => part !== null && part !== "").join(" · ");
}

function rowsOf(setup: Setup): readonly SetupRow[] {
  const binding = (row: Binding, note: string | null): SetupRow => ({
    id: row.id,
    title: joined(row.providerLabel, row.scopeLabel),
    detail: joined(row.bot.title, note),
    state: bindingState(row),
    tone: row.outcome === "keeps_running" ? "muted" : "notice",
  });
  return [
    ...setup.slackImpacts.map((row) => binding(row, slackNote(row))),
    ...setup.secrets.map((row): SetupRow => ({
      id: row.id,
      title: row.key,
      detail: formatBotAttribution(row.bots),
      state:
        row.status === "check-on-host"
          ? `Check on ${row.targetHostLabel ?? "computer"}`
          : row.status === "missing"
            ? "Needs secret"
            : "Couldn’t check",
      tone: row.status === "unchecked" ? "muted" : "notice",
    })),
    ...setup.mcpServers.map((row): SetupRow => ({
      id: row.id,
      title: row.name,
      detail: joined(formatBotAttribution(row.bots), "MCP tools"),
      state: row.status === "missing" ? "Not connected" : "Couldn’t check",
      tone: row.status === "unchecked" ? "muted" : "notice",
    })),
    ...setup.otherBindings.map((row) => binding(row, otherNote(row))),
  ];
}

/** What the moving bots use, against what the destination has. */
export function MoveDetails({ review }: { review: Review }) {
  const go = useNavigator();
  const { overview, rechecking, checkAgain } = useReview(review);
  const [open, setOpen] = useState(false);
  const { name } = review.destination;
  if (overview === null)
    return <Busy label={`Checking the setup in ${name}`} />;
  const { setup } = overview;
  const rows = rowsOf(setup);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <View style={styles.words}>
        <AppText kind="subhead" tone="muted">
          Read-only check of what moving bots use against {name}. Add missing
          items in Settings after moving.
        </AppText>
      </View>
      {rows.length > 0 ? (
        <Group>
          {rows.map((row) => (
            <Row
              key={row.id}
              title={row.title}
              subtitle={row.detail || undefined}
              trailing={
                <View style={styles.state}>
                  <AppText kind="footnote" tone={row.tone}>
                    {row.state}
                  </AppText>
                </View>
              }
            />
          ))}
        </Group>
      ) : (
        <View style={styles.words}>
          <AppText kind="body">
            {setup.checking
              ? `Checking the setup in ${name}…`
              : `Everything moving bots use is configured in ${name}.`}
          </AppText>
        </View>
      )}
      {setup.alreadyConfiguredFolded !== null && (
        <Group>
          <Row
            title={setup.alreadyConfiguredFolded}
            symbol={open ? "chevron.down" : "chevron.right"}
            onPress={() => setOpen(!open)}
          />
          {open &&
            setup.alreadyConfigured.map((item) => (
              <Row
                key={item.id}
                title={item.label}
                subtitle={formatBotAttribution(item.bots) || undefined}
              />
            ))}
        </Group>
      )}
      <Group>
        <Row
          title={rechecking ? "Checking…" : "Check again"}
          tone="accent"
          disabled={rechecking}
          onPress={checkAgain}
        />
        {setup.slackImpacts.some((row) => row.showOpenConnectors) && (
          <Row
            title="Open Connectors"
            tone="accent"
            onPress={() => go.openSettings("mcp-servers")}
          />
        )}
      </Group>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: 12, paddingBottom: 28, gap: 18 },
  words: { paddingHorizontal: 20 },
  state: { maxWidth: 130 },
});
