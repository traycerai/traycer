import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type {
  SandboxUsageRow,
  TaskSandboxView,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  SANDBOX_USAGE_UNAVAILABLE,
  sandboxCharge,
  sandboxMinutes,
  sandboxTotalNote,
} from "@/lib/factory-dashboard/dashboard-sandbox-figures";
import { useAppearance } from "../../../appearance";
import { AppText, SkeletonRows, Symbol } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { Card, Link, Muted } from "../Card";
import { SandboxScreen } from "../SandboxScreen";
import { useSandboxes, type SandboxPaging, type Sandboxes } from "../sandboxes";
import { useTabScope, useTaskScope } from "../scope";

type Widget = DashboardWidgetOf<"sandboxes">;

/** The task's charged sandboxes: one line that opens the list, or the list. */
export function SandboxesWidget({ widget }: { widget: Widget }) {
  const { range } = useTabScope();
  const sandboxes = useSandboxes(widget.query, range);
  const table = widget.visualization === "table";
  const [expanded, setExpanded] = useState(false);
  const { view } = sandboxes;
  if (!table && view === null) return null;
  const open = table || expanded;
  const total = view === null ? null : totalCharge(view);
  return (
    <Card
      widgetId={widget.widgetId}
      title={factoryWidgetTitle(widget, "all")}
      heading={null}
      controls={
        total === null ? null : (
          <AppText kind="subhead" weight="600" style={styles.number}>
            {total}
          </AppText>
        )
      }
      draws="other"
      notes={[
        ...(open && sandboxes.byChargeInstead ? ["Largest charge first."] : []),
        "Charged separately. A sandbox shared with other tasks shows its full charge.",
      ]}
    >
      {view === null ? (
        <Without without={sandboxes.without} />
      ) : (
        <>
          {open && <List view={view} paging={sandboxes.paging} />}
          {!open && sandboxTotalNote(view) !== null && (
            <AppText kind="caption" tone="muted">
              {sandboxTotalNote(view)}
            </AppText>
          )}
          {!table && (
            <Link
              label={expanded ? "Hide sandboxes" : "Show sandboxes"}
              onPress={() => setExpanded(!expanded)}
            />
          )}
        </>
      )}
    </Card>
  );
}

/** The charge of all of them; `null` where there is none to name. */
function totalCharge(view: TaskSandboxView): string | null {
  if (view.loading) return "Loading…";
  return view.empty ? null : sandboxCharge(view.chargedMc);
}

function Without({ without }: { without: Sandboxes["without"] }) {
  if (without === "loading") return <SkeletonRows count={2} />;
  return (
    <Muted>
      {without === "unavailable"
        ? SANDBOX_USAGE_UNAVAILABLE
        : "No sandbox charges in this period."}
    </Muted>
  );
}

function List({
  view,
  paging,
}: {
  view: TaskSandboxView;
  paging: SandboxPaging;
}) {
  const note = sandboxTotalNote(view);
  return (
    <View>
      {view.loading && view.rows.length === 0 && <SkeletonRows count={2} />}
      {note !== null && <Muted>{note}</Muted>}
      {view.rows.map((row) => (
        <SandboxRow key={row.sandboxId} row={row} />
      ))}
      {paging.failed && !paging.loadingMore && (
        <Muted>Couldn't load more sandboxes.</Muted>
      )}
      {paging.hasMore && (
        <View style={styles.more}>
          {paging.loadingMore ? (
            <Muted>Loading…</Muted>
          ) : (
            <Link label="Show more" onPress={paging.onMore} />
          )}
        </View>
      )}
    </View>
  );
}

function SandboxRow({ row }: { row: SandboxUsageRow }) {
  const { colors } = useAppearance();
  const { computer, task } = useTaskScope();
  const { range } = useTabScope();
  const navigator = useNavigator();
  const { name, report, sandboxId, selectable } = row;
  const suspended = report?.suspendedMinutes ?? 0;
  const time = [
    ...(report?.awakeMinutes == null
      ? []
      : [`${sandboxMinutes(report.awakeMinutes)} awake`]),
    ...(suspended === 0 ? [] : [`${sandboxMinutes(suspended)} suspended`]),
  ].join(", ");
  const charge = sandboxCharge(report?.settledAmountMc);
  const open = selectable && name !== undefined;
  return (
    <Pressable
      accessibilityRole={open ? "button" : "text"}
      accessibilityLabel={[name ?? "Sandbox", time, charge].join(", ")}
      disabled={!open}
      onPress={() =>
        navigator.push({
          title: name ?? "Sandbox",
          render: () => (
            <SandboxScreen
              computer={computer}
              task={task}
              sandboxId={sandboxId}
              name={name ?? "Sandbox"}
              windowDays={range.windowDays}
            />
          ),
        })
      }
      style={[styles.row, { borderColor: colors.border }]}
    >
      <View style={styles.words}>
        <AppText kind="subhead" numberOfLines={1}>
          {name ?? "Sandbox"}
        </AppText>
        {time !== "" && (
          <AppText kind="caption" tone="muted">
            {time}
          </AppText>
        )}
      </View>
      <AppText kind="subhead" style={styles.number}>
        {charge}
      </AppText>
      {open && (
        <Symbol
          name="chevron.right"
          size={11}
          weight="semibold"
          color={colors.muted}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  number: { fontVariant: ["tabular-nums"] },
  more: { alignItems: "flex-start", paddingTop: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  words: { flex: 1, gap: 1 },
});
