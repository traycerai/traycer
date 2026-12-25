import type { SFSymbol } from "expo-symbols";
import { useState, type ReactNode } from "react";
import {
  LayoutAnimation,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  AFTER_THE_MOVE,
  PLAN_CHANGED_NOTICE,
  REPLACED_CURRENT_COLUMN,
  type MoveReview,
  type MoveReviewGroup,
  type MoveReviewName,
  type MoveReviewReplacedRow,
  type MoveReviewSection,
} from "@/components/settings/move/one-plan/move-review-model";
import { TEAM_TRANSFER_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import { useAppearance } from "../../../appearance";
import { Group, Note, Row } from "../../controls";
import { Hero, Notice, SIDE_SYMBOLS, Step, type Leave } from "./parts";
import type { ComputerSide } from "./reference/routes";

const NAMES_SHOWN = 5;

function groupSymbol(id: string): SFSymbol {
  if (id === "variable" || id === "shell" || id === "provider_env")
    return "terminal";
  if (id === "connector" || id === "machine_connector") return "powerplug";
  if (id === "skill" || id === "machine_skill") return "sparkles";
  return id.includes("auto_judge") ? "key" : "square.grid.2x2";
}

function Line({
  children,
  tone,
  struck,
}: {
  children: ReactNode;
  tone: "text" | "muted";
  struck: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Text
      selectable
      style={[
        styles.line,
        {
          color: colors[tone],
          textDecorationLine: struck ? "line-through" : "none",
        },
      ]}
    >
      {children}
    </Text>
  );
}

function Names({ names }: { names: readonly MoveReviewName[] }) {
  const { colors } = useAppearance();
  const [open, setOpen] = useState(false);
  const long = names.length > NAMES_SHOWN;
  return (
    <View style={{ gap: 6 }}>
      {long && !open ? (
        <Line tone="muted" struck={false}>
          {names
            .slice(0, NAMES_SHOWN)
            .map(({ name }) => name)
            .join(", ")}
          {` and ${String(names.length - NAMES_SHOWN)} more`}
        </Line>
      ) : (
        names.map(({ name, detail }, index) => (
          <Line key={`${String(index)}:${name}`} tone="muted" struck={false}>
            {detail === null ? name : `${name} · ${detail}`}
          </Line>
        ))
      )}
      {long && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          hitSlop={10}
          onPress={() => {
            LayoutAnimation.configureNext(
              LayoutAnimation.Presets.easeInEaseOut,
            );
            setOpen(!open);
          }}
        >
          <Text style={[styles.more, { color: colors.text }]}>
            {open ? "Hide list" : `Show all ${String(names.length)}`}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

function GroupRow({ group }: { group: MoveReviewGroup }) {
  return (
    <Row
      label={group.title}
      symbol={groupSymbol(group.id)}
      detail={
        (group.names.length > 0 || group.detail !== null) && (
          <View style={{ gap: 6 }}>
            {group.names.length > 0 && <Names names={group.names} />}
            {group.detail !== null && (
              <Line tone="muted" struck={false}>
                {group.detail}
              </Line>
            )}
          </View>
        )
      }
    />
  );
}

function Side({
  label,
  value,
  detail,
  after,
}: {
  label: string;
  value: string;
  detail: string | null;
  after: boolean;
}) {
  return (
    <View style={styles.side}>
      <Line tone="muted" struck={false}>
        {label}
      </Line>
      <Line tone={after ? "text" : "muted"} struck={!after}>
        {value}
      </Line>
      {detail !== null && (
        <Line tone="muted" struck={false}>
          {detail}
        </Line>
      )}
    </View>
  );
}

function ReplacedRow({ row }: { row: MoveReviewReplacedRow }) {
  return (
    <Row
      label={row.label}
      detail={
        <View style={styles.sides}>
          <Side
            label={REPLACED_CURRENT_COLUMN}
            value={row.before}
            detail={row.beforeDetail}
            after={false}
          />
          <Side
            label={AFTER_THE_MOVE}
            value={row.after}
            detail={row.afterDetail}
            after
          />
        </View>
      }
    />
  );
}

function Section({ section }: { section: MoveReviewSection }) {
  switch (section.kind) {
    case "remote_access":
      return (
        <Group>
          <Row
            label="Who can reach this host"
            detail={`${section.before} → ${section.after}`}
            symbol="network"
          />
        </Group>
      );
    case "replaced":
      return (
        <Group title={section.heading} footer={section.description}>
          {section.rows.map((row) => (
            <ReplacedRow key={row.id} row={row} />
          ))}
        </Group>
      );
    case "gain":
    case "same":
      return (
        <Group>
          <Row
            label={section.title}
            symbol={section.kind === "gain" ? "plus" : "checkmark"}
            detail={section.names.length > 0 && <Names names={section.names} />}
          />
        </Group>
      );
    case "stay":
      return section.groups.length === 0 ? null : (
        <Group title={section.heading} footer={section.description}>
          {section.groups.map((group) => (
            <GroupRow key={group.id} group={group} />
          ))}
        </Group>
      );
    case "move":
    case "keep":
    case "depart":
      if (section.groups.length > 0)
        return (
          <Group title={section.heading} footer={section.note}>
            {section.groups.map((group) => (
              <GroupRow key={group.id} group={group} />
            ))}
          </Group>
        );
      return section.note === null ? null : (
        <Group title={section.heading}>
          <Row label={section.note} />
        </Group>
      );
  }
}

function sectionKey(section: MoveReviewSection): string {
  switch (section.kind) {
    case "remote_access":
    case "replaced":
      return section.kind;
    case "gain":
    case "same":
      return `${section.kind}:${section.title}`;
    case "stay":
    case "move":
    case "keep":
    case "depart":
      return `${section.kind}:${section.heading}`;
  }
}

/** Everything one move changes, and its confirmation. */
export function Review({
  review,
  side,
  stale,
  error,
  intoTeam,
  sending,
  disabled,
  leave,
  onConfirm,
  children,
}: {
  review: MoveReview;
  side: ComputerSide;
  /** The plan was read again since the person opened it. */
  stale: boolean;
  error: string | null;
  intoTeam: boolean;
  sending: boolean;
  disabled: boolean;
  leave: Leave;
  onConfirm: () => void;
  children: ReactNode;
}) {
  return (
    <Step
      title=""
      leave={leave}
      locked={sending && leave.label === "Back"}
      main={{
        label: review.confirmLabel,
        busy: sending,
        disabled,
        onPress: onConfirm,
      }}
      problem={error}
    >
      <Hero
        symbol={SIDE_SYMBOLS[side]}
        title={review.title}
        detail={review.subtitle}
      />
      {stale && <Notice tone="warning">{PLAN_CHANGED_NOTICE}</Notice>}
      {review.sections.map((section) => (
        <Section key={sectionKey(section)} section={section} />
      ))}
      {children}
      {intoTeam && (
        <Group title="What the team receives">
          {TEAM_TRANSFER_DISCLOSURE.map((line) => (
            <Row key={line} label={line} />
          ))}
        </Group>
      )}
      <Note>{review.footer}</Note>
    </Step>
  );
}

const styles = StyleSheet.create({
  line: { fontSize: 13, lineHeight: 18 },
  more: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  sides: { flexDirection: "row", gap: 12 },
  side: { flex: 1, gap: 2 },
});
