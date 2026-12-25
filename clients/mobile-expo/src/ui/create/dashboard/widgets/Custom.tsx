import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  FactoryCustomMetricDefinition,
  FactoryCustomMetricWidget,
} from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  buildCustomChart,
  customDefinitionFacts,
  customIsEmpty,
  customLastObserved,
  customRefusalCopy,
  customStatFigure,
  customTargetView,
  customTotalValue,
  customWidgetNotes,
} from "@/lib/factory-dashboard/factory-custom-metrics";
import {
  factoryWidgetTitle,
  perWeekTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { BarChart, CHART_HEIGHT } from "../BarChart";
import {
  Card,
  Failed,
  Ghost,
  Link,
  Muted,
  NotByLabel,
  StatBody,
} from "../Card";
import { useCustomMetric, type Answer } from "../reads";
import { supports, useTabScope, useTaskScope } from "../scope";

type Response = Answer<"host.factory.metrics.custom">;

/**
 * A metric a bot defined and its monitors publish, as the widget asks: the
 * period's figure, or one value a day. It always says that agents report it.
 */
export function CustomWidget({
  widget,
}: {
  widget: FactoryCustomMetricWidget;
}) {
  const { remote } = useTaskScope();
  const { labelFilter, range } = useTabScope();
  const supported = supports(remote, "host.factory.metrics.custom");
  const answer = useCustomMetric(range, widget.query, supported);
  const [about, setAbout] = useState(false);
  const { data } = answer;
  const stat = widget.visualization === "stat";
  const weekly = range.weekly && !stat;
  const title = factoryWidgetTitle(widget, "all");
  const byLabel = labelFilter.length > 0;
  return (
    <Card
      widgetId={widget.widgetId}
      title={weekly ? perWeekTitle(title) : title}
      heading={null}
      controls={
        data === null || byLabel ? null : (
          <Link
            label={about ? "Hide" : "About"}
            onPress={() => setAbout(!about)}
          />
        )
      }
      draws={stat ? "other" : "bars"}
      notes={byLabel ? [] : customWidgetNotes(widget, data ?? undefined)}
    >
      {byLabel ? (
        <NotByLabel />
      ) : !supported ? (
        <Muted>Not available here yet.</Muted>
      ) : data !== null ? (
        <Figure widget={widget} weekly={weekly} response={data} />
      ) : answer.error !== null && !answer.loading ? (
        <Refused
          widget={widget}
          error={answer.error}
          onRetry={() => void answer.refresh()}
        />
      ) : (
        <Ghost height={stat ? 48 : CHART_HEIGHT.wide} />
      )}
      {about && !byLabel && data !== null && <About response={data} />}
    </Card>
  );
}

function Refused({
  widget,
  error,
  onRetry,
}: {
  widget: FactoryCustomMetricWidget;
  error: Error;
  onRetry: () => void;
}) {
  const refusal =
    error instanceof HostRpcError ? customRefusalCopy(error, widget) : null;
  return refusal === null ? (
    <Failed onRetry={onRetry} />
  ) : (
    <Muted>{refusal}</Muted>
  );
}

/** The pinned definition: what the figure is and how it is combined. */
function About({ response }: { response: Response }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.about, { backgroundColor: colors.fill }]}>
      {[
        ...customDefinitionFacts(response.definition),
        customLastObserved(response),
      ].map((fact) => (
        <AppText key={fact} kind="caption" tone="muted">
          {fact}
        </AppText>
      ))}
    </View>
  );
}

function Figure({
  widget,
  weekly,
  response,
}: {
  widget: FactoryCustomMetricWidget;
  weekly: boolean;
  response: Response;
}) {
  const { onAskAgent } = useTabScope();
  const title = factoryWidgetTitle(widget, "all");
  const chart = useMemo(
    () => buildCustomChart({ widget, response, weekly }),
    [widget, response, weekly],
  );
  const empty = customIsEmpty(response);
  if (empty || widget.visualization === "stat") {
    const figure = customStatFigure(response);
    return (
      <>
        <StatBody
          value={figure.value}
          more={null}
          details={[figure.detail]}
          onOpen={null}
        />
        {!empty && (
          <Target
            definition={response.definition}
            value={customTotalValue(response)}
          />
        )}
        {empty && onAskAgent !== null && (
          <Link
            label="Ask an agent to report this"
            onPress={() => onAskAgent(`Report ${title}.`)}
          />
        )}
      </>
    );
  }
  return (
    <>
      <BarChart
        columns={chart.columns}
        scale={chart.scale}
        weekly={weekly}
        formatValue={chart.formatValue}
        caption={title}
        totals={null}
        size="wide"
        hides={false}
      />
      <Target definition={response.definition} value={null} />
    </>
  );
}

/** The target, and for the period's figure whether it was met. */
function Target({
  definition,
  value,
}: {
  definition: FactoryCustomMetricDefinition;
  value: number | null;
}) {
  const target = customTargetView(definition, value);
  if (target === null) return null;
  return (
    <View style={styles.target}>
      <AppText kind="caption" tone="muted">
        {target.label}
      </AppText>
      {target.met !== null && (
        <AppText
          kind="caption"
          weight="600"
          tone={target.met ? "success" : "error"}
        >
          {target.met ? "Met" : "Missed"}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  about: { borderRadius: 10, padding: 10, gap: 3 },
  target: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
