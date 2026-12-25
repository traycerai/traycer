import { StyleSheet, Text, View } from "react-native";
import type {
  ChatApprovalReason,
  ChatApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import type { ApprovalCardText } from "@traycer/protocol/host/agent/gui/approval-text";
import type { ToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import {
  isJudgeUnavailableReason,
  JUDGE_FIX_IN_SETTINGS_LABEL,
  judgeUnavailableHumanLine,
} from "@/components/chat/segments/approval-card-disclosure";
import {
  allowRuleDraftSettings,
  AUTO_JUDGE_ALLOW_FROM_NOW_ON_LABEL,
  autoJudgeTierLine,
  autoModeRuleDisplayName,
  autoModeRuleDraftAction,
  autoModeRuleDraftWorkspace,
} from "@/lib/auto-mode/auto-mode-rule-copy";
import {
  Ask,
  CardButton,
  Disclosure,
  Mono,
  styles as kit,
  useCardColors,
  Why,
} from "./kit";
import { usePermissionSettings } from "./permission-settings";
import { useSession } from "./session";

export function inputText(detail: ToolInputDetail): string {
  if (detail.kind === "command") return detail.command;
  return detail.entries
    .map((entry) => `${entry.label}: ${entry.value}`)
    .join("\n");
}

/** The call an approval asks about: its name, what it is for, its input. */
export function CallDetails({
  toolName,
  text,
}: {
  /** `null` where the card's title already names the tool. */
  toolName: string | null;
  text: ApprovalCardText;
}) {
  const colors = useCardColors();
  return (
    <View style={kit.stack}>
      {toolName === null ? null : <Ask>{bareToolName(toolName)}</Ask>}
      {text.headline === null ? null : (
        <Text selectable style={[styles.headline, { color: colors.text }]}>
          {text.headline}
        </Text>
      )}
      {text.inputSummary === null ? null : <Mono text={text.inputSummary} />}
      {text.inputDetail === null ? null : (
        <Disclosure
          label={
            text.inputDetail.kind === "command" ? "Full command" : "Full input"
          }
        >
          <Mono text={inputText(text.inputDetail)} />
        </Disclosure>
      )}
    </View>
  );
}

/** What the provider said about the ask, beside the call itself. */
export function DisplayFacts({
  facts,
}: {
  facts: NonNullable<ChatApprovalState["displayFacts"]>;
}) {
  const colors = useCardColors();
  if (facts.length === 0) return null;
  return (
    <View>
      {facts.map((fact) => (
        <Text
          key={`${fact.label}|${fact.value}`}
          selectable
          style={[kit.why, { color: colors.muted }]}
        >
          {fact.label + "  "}
          <Text style={{ color: colors.text }}>{fact.value}</Text>
        </Text>
      ))}
    </View>
  );
}

/**
 * Drafts the rule that would allow this call from now on, for the person to
 * read and save in Settings. `null` where the rules are not theirs to change,
 * or nothing names the call: a rule for the category alone would allow all of
 * it.
 */
export function useRuleDraft(approval: ChatApprovalState | null) {
  const session = useSession();
  const { ownRules, open } = usePermissionSettings();
  const reason = approval?.reason ?? null;
  if (!ownRules || approval === null || reason?.tier !== "soft") return null;
  const action = autoModeRuleDraftAction({
    inputSummary: deriveToolInputSummary(approval.toolName, approval.input),
    toolName: approval.toolName,
  });
  if (action === null) return null;
  return () =>
    open(
      allowRuleDraftSettings({
        ruleName: autoModeRuleDisplayName(reason.rule),
        action,
        workspace: autoModeRuleDraftWorkspace(
          session?.store.getState().worktreeBinding ?? null,
        ),
      }),
    );
}

/** The judge's rule, why it asked, and the rule that would stop it asking. */
export function RuledReason({ approval }: { approval: ChatApprovalState }) {
  const draft = useRuleDraft(approval);
  if (approval.reason === null) return null;
  return (
    <>
      <JudgeReason reason={approval.reason} rule />
      {draft === null ? null : (
        <CardButton
          label={AUTO_JUDGE_ALLOW_FROM_NOW_ON_LABEL}
          look="plain"
          symbol={null}
          busy={false}
          disabled={false}
          press={draft}
        />
      )}
    </>
  );
}

/** Why it was asked. `rule` adds the judge's rule and what the rule means. */
export function JudgeReason({
  reason,
  rule,
}: {
  reason: ChatApprovalReason;
  rule: boolean;
}) {
  const colors = useCardColors();
  const tier = rule ? autoJudgeTierLine(reason.tier) : null;
  const undecided = isJudgeUnavailableReason(reason.text)
    ? judgeUnavailableHumanLine(reason.text)
    : null;
  return (
    <View style={styles.reason}>
      {rule ? (
        <Text style={[styles.rule, { color: colors.text }]}>
          {autoModeRuleDisplayName(reason.rule)}
        </Text>
      ) : null}
      <Why>{undecided?.sentence ?? reason.text}</Why>
      {undecided?.fixInJudgeSettings === true ? <FixInJudge /> : null}
      {tier === null ? null : <Why>{tier}</Why>}
    </View>
  );
}

/** The judge is the person's to set only where the computer keeps its own settings. */
function FixInJudge() {
  const { ownRules, open } = usePermissionSettings();
  return (
    <CardButton
      label={ownRules ? JUDGE_FIX_IN_SETTINGS_LABEL : "Open Permissions"}
      look="plain"
      symbol={null}
      busy={false}
      disabled={false}
      press={() => open({ tab: ownRules ? "judge" : null, draft: null })}
    />
  );
}

/** The files an edit touches, the first few and the rest behind a row. */
export function Paths({ paths }: { paths: readonly string[] }) {
  const shown = paths.length > 4 ? paths.slice(0, 3) : paths;
  const rest = paths.slice(shown.length);
  if (paths.length === 0) return null;
  return (
    <View style={kit.stack}>
      <Mono text={shown.join("\n")} />
      {rest.length === 0 ? null : (
        <Disclosure label={`${rest.length} more files`}>
          <Mono text={rest.join("\n")} />
        </Disclosure>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  headline: { fontSize: 15, lineHeight: 20 },
  reason: { gap: 4 },
  rule: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
});
