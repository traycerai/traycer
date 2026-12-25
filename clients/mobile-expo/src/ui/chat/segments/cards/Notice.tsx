import { StyleSheet, View } from "react-native";
import type { ProviderNoticeDetail } from "@traycer/protocol/persistence/epic/content-blocks";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
import { inlineMessageFor } from "@/stores/chats/hidden-transcript-notices";
import type { ProviderNoticeSegment } from "@/stores/composer/chat-store";
import { AppText, Symbol } from "../../../parts";
import { Breathing } from "../work/parts";
import { useOpen } from "../work/store";
import { Mono, SettledCard, useCardColors, Why } from "./kit";
import { QuietRow } from "./QuietRow";

/** Something the provider reported about the turn: a rerouted model, a retry. */
export function ProviderNotice({
  segment,
}: {
  segment: ProviderNoticeSegment;
}) {
  const colors = useCardColors();
  const [open, toggle] = useOpen(segment.id);
  const { title, details, tone } = segment;
  const retry = segment.presentation === "retry";
  const message = retry
    ? null
    : inlineMessageFor(segment.noticeKind, segment.message);
  const opens = details.length > 0;
  const color = tone === "warning" && !retry ? colors.notice : colors.muted;
  return (
    <View>
      <QuietRow
        icon={
          <Symbol
            name={
              retry
                ? "wifi"
                : tone === "warning"
                  ? "exclamationmark.triangle"
                  : "info.circle"
            }
            size={13}
            color={color}
          />
        }
        hint={retry ? "Reported by Codex" : null}
        press={opens ? toggle : null}
        open={opens ? open : null}
      >
        <Breathing active={segment.status === "streaming"}>
          <AppText kind="footnote" tone="muted">
            <AppText kind="footnote" style={{ color }}>
              {title}
            </AppText>
            {message === null ? null : ` · ${message}`}
          </AppText>
        </Breathing>
      </QuietRow>
      {open && opens ? <Details details={details} /> : null}
    </View>
  );
}

function Details({ details }: { details: readonly ProviderNoticeDetail[] }) {
  const colors = useCardColors();
  return (
    <View style={[styles.details, { backgroundColor: colors.fill }]}>
      {details.map((detail) => (
        <View key={`${detail.label}:${detail.value}`} style={styles.detail}>
          <AppText kind="footnote" tone="muted">
            {detail.label}
          </AppText>
          <AppText kind="footnote" selectable style={styles.value}>
            {detail.value}
          </AppText>
        </View>
      ))}
    </View>
  );
}

/** The computer's warning that a command ran without being checked first. */
export function UncheckedCommand({ message }: { message: string | null }) {
  const command = uncheckedCommandOf(message);
  return (
    <SettledCard
      label="Command that ran unchecked"
      kind="Permission"
      verdict={{
        symbol: {
          name: "exclamationmark.triangle.fill",
          fallback: "alert-triangle",
        },
        tone: "warning",
        words: "Ran unchecked",
      }}
      subject={command}
      mono
      at={null}
      link={null}
      notice={null}
    >
      {command === "" ? null : <Mono text={command} />}
      <Why>This command ran without being checked first.</Why>
    </SettledCard>
  );
}

const styles = StyleSheet.create({
  details: {
    borderRadius: 16,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
    marginBottom: 6,
  },
  detail: { gap: 1 },
  value: { flexShrink: 1 },
});
