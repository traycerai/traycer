import { use, useEffect, useRef, type ReactNode } from "react";
import {
  ActionSheetIOS,
  ActivityIndicator,
  StyleSheet,
  View,
} from "react-native";
import {
  SECRET_REMOVING_LABEL,
  type SecretUsedByLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { useAppearance } from "../../../appearance";
import { Run } from "../render/content";
import { Button } from "../render/ui/button";
import { PanelLeadContext } from "./form";

interface Props {
  readonly secretName: string;
  readonly impactLine: string;
  /** What Remove doesn't reach on computers. */
  readonly computersLines: readonly string[];
  /** The connectors that use the key, around a link to Connectors. */
  readonly usedBy: SecretUsedByLine | null;
  readonly onOpenConnectors: () => void;
  readonly blockedReason: string | null;
  readonly errorText: string | null;
  /** The answer was final for this panel: it only closes. */
  readonly finished: boolean;
  readonly isPending: boolean;
  /** The viewer can no longer change the list. */
  readonly locked: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/**
 * Remove asks in the system's action sheet as soon as the current version is
 * known. What it waits for, and what a refused one answered, is in the row.
 */
export function SecretInlineDeletePanel(props: Props) {
  const { colors } = useAppearance();
  const lead = use(PanelLeadContext);
  const { blockedReason, errorText, finished, isPending, locked } = props;
  const latest = useRef(props);
  latest.current = props;
  const shown = useRef(false);
  const ask = useRef(() => {
    const { impactLine, computersLines, usedBy, secretName } = latest.current;
    const connectors = usedBy === null ? [] : [`Open ${usedBy.link}`];
    const options = ["Remove", ...connectors, "Cancel"];
    shown.current = true;
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: `Remove ${secretName}?`,
        message: [
          impactLine,
          ...computersLines,
          ...(usedBy === null
            ? []
            : [`${usedBy.before}${usedBy.link}${usedBy.after}`]),
        ].join("\n\n"),
        options,
        destructiveButtonIndex: 0,
        cancelButtonIndex: options.length - 1,
      },
      (index) => {
        if (!shown.current) return;
        shown.current = false;
        if (index === 0) latest.current.onConfirm();
        else if (index === options.length - 1) latest.current.onCancel();
        else latest.current.onOpenConnectors();
      },
    );
  });

  const askable = blockedReason === null && !locked;
  const asked = useRef(false);
  useEffect(() => {
    if (!askable || asked.current) return;
    asked.current = true;
    ask.current();
  }, [askable]);
  useEffect(
    () => () => {
      if (!shown.current) return;
      shown.current = false;
      ActionSheetIOS.dismissActionSheet();
    },
    [],
  );

  const says = errorText ?? (finished ? null : blockedReason);
  const muted = { color: colors.muted, fontSize: 13, lineHeight: 18 };
  let body: ReactNode = null;
  if (isPending)
    body = (
      <View style={styles.line}>
        <ActivityIndicator size="small" color={colors.muted} />
        <Run style={muted} lines={undefined}>
          {SECRET_REMOVING_LABEL}
        </Run>
      </View>
    );
  else if (says !== null)
    body = (
      <>
        <Run
          style={
            errorText === null ? muted : { ...muted, color: colors.notice }
          }
          lines={undefined}
        >
          {says}
        </Run>
        <View style={styles.actions}>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onClick={props.onCancel}
          >
            {finished ? "Close" : "Cancel"}
          </Button>
          {!finished && errorText !== null && (
            <Button
              type="button"
              variant="destructive"
              size="xs"
              disabled={!askable}
              onClick={() => ask.current()}
            >
              Remove
            </Button>
          )}
        </View>
      </>
    );
  if (body === null && lead === null) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.panel, body !== null && styles.filled]}
    >
      {lead}
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 10, paddingHorizontal: 16 },
  filled: { paddingBottom: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  actions: { flexDirection: "row", gap: 8 },
});
