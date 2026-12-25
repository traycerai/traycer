import { ScrollView, StyleSheet, View } from "react-native";
import {
  formatRepoGroupLabel,
  prChecksSummary,
  prRowIdentityLabel,
  prRowTitleText,
} from "@/lib/pr/pr-list-projection";
import { useAppearance } from "../../../appearance";
import { AppText, ContextMenu, Row, Symbol } from "../../../parts";
import {
  faceLabel,
  githubItems,
  prFace,
  StateIcon,
} from "../../../resources/prs/look";
import { PrScreen } from "../../../resources/prs/PrScreen";
import { useNavigator } from "../../../shell/navigator";
import { useTranscript } from "../../segments/context";
import type { WorkPlace } from "./data";
import type { ChatPull } from "./pulls";

/** The pull requests the chat made. A tap opens one on GitHub. */
export function PullList({
  place,
  pulls,
}: {
  place: WorkPlace;
  pulls: readonly ChatPull[];
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const { openLink } = useTranscript();
  const { computer, task } = place;
  return (
    <ScrollView contentContainerStyle={styles.list}>
      {pulls.map((pull) => {
        const { base, githubHost, prUrl } = pull;
        const face = prFace(pull);
        const checks = prChecksSummary(pull.checksRollup);
        const identity = `${formatRepoGroupLabel(base)} ${prRowIdentityLabel(pull)}`;
        const title = prRowTitleText(pull);
        const facts = [
          title === null ? null : identity,
          faceLabel(face),
          checks === null ? null : `Checks · ${checks.label}`,
        ].filter((fact) => fact !== null);
        return (
          <ContextMenu
            key={prUrl}
            items={[
              ...(githubHost === null
                ? []
                : [
                    {
                      title: "Open Here",
                      symbol: "arrow.triangle.pull" as const,
                      onPress: () =>
                        navigator.push({
                          title: title ?? identity,
                          render: () => (
                            <PrScreen
                              remote={computer.remote}
                              task={task}
                              place={{ githubHost, ...base }}
                            />
                          ),
                        }),
                    },
                  ]),
              ...githubItems(prUrl),
            ]}
          >
            <Row
              title={title ?? identity}
              subtitle={facts.join("  ")}
              leading={<StateIcon face={face} size={19} />}
              trailing={
                <View style={styles.marks}>
                  {checks?.tone === "fail" && (
                    <AppText kind="footnote" tone="error">
                      Failing
                    </AppText>
                  )}
                  <Symbol
                    name="arrow.up.right"
                    size={12}
                    color={colors.muted}
                  />
                </View>
              }
              onPress={() => openLink(prUrl)}
            />
          </ContextMenu>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 4 },
  marks: { flexDirection: "row", alignItems: "center", gap: 8 },
});
