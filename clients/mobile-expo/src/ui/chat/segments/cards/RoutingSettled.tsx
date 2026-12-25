import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { ProviderNoticeReceiptStep } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  NOTHING_COULD_BE_TRIED_LABEL,
  ROUTING_SETTINGS_LABEL,
} from "@/components/chat/fallback/fallback-copy";
import { fallbackHarnessForProviderLabel } from "@/components/chat/fallback/fallback-identity";
import {
  receiptCrossesProviders,
  receiptStepText,
} from "@/components/chat/fallback/routing-receipt";
import { useSampledNow } from "@/lib/relative-time";
import { AppText, IconButton } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { useCardColors } from "./kit";
import { useNames } from "./names";
import { Problem } from "./Problem";

/** Model routing tried what it could, and the turn still failed. */
export function RoutingSettled({
  title,
  message,
  steps,
  children,
}: {
  title: string;
  message: string | null;
  steps: readonly ProviderNoticeReceiptStep[];
  children: ReactNode;
}) {
  const navigator = useNavigator();
  return (
    <Problem
      interrupted
      headline={title}
      aside={
        <IconButton
          symbol="gearshape"
          size={17}
          tone="muted"
          label={ROUTING_SETTINGS_LABEL}
          onPress={() => navigator.openSettings("fallback")}
        />
      }
    >
      {message ? (
        <AppText kind="subhead" selectable>
          {message}
        </AppText>
      ) : null}
      {steps.length === 0 ? (
        <AppText kind="footnote" tone="muted">
          {NOTHING_COULD_BE_TRIED_LABEL}
        </AppText>
      ) : (
        <Receipt steps={steps} />
      )}
      {children}
    </Problem>
  );
}

function Receipt({ steps }: { steps: readonly ProviderNoticeReceiptStep[] }) {
  const colors = useCardColors();
  const now = useSampledNow();
  const { modelLabelFor } = useNames(
    steps.map(({ providerLabel }) => ({
      harnessId: fallbackHarnessForProviderLabel(providerLabel),
      profileId: null,
    })),
  );
  const crossesProviders = receiptCrossesProviders(steps);
  return (
    <View style={styles.steps}>
      {steps.map((step, index) => {
        const words = receiptStepText(step, {
          modelLabelFor,
          crossesProviders,
          now,
        });
        return (
          <View
            // A receipt is written once, so a step's place is its identity.
            key={index}
            accessible
            accessibilityLabel={`Step ${index + 1}: ${words}, ${step.endedLabel}`}
            style={styles.step}
          >
            <AppText kind="footnote" tone="muted" style={styles.number}>
              {index + 1}
            </AppText>
            <AppText kind="footnote" style={styles.words}>
              {words}
            </AppText>
            <AppText kind="footnote" style={{ color: colors.danger }}>
              {step.endedLabel}
            </AppText>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  steps: { gap: 6 },
  step: { flexDirection: "row", gap: 8 },
  number: { minWidth: 14, fontVariant: ["tabular-nums"] },
  words: { flex: 1 },
});
