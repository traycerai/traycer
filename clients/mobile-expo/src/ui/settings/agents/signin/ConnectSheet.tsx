import { useEffect, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import {
  attemptPhase,
  attemptStatus,
} from "@/components/settings/environment/connector-attempt-status";
import {
  returnActions,
  returnNotice,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { copyText } from "../../../../native/clipboard";
import { useAppearance } from "../../../appearance";
import {
  AppText,
  haptic,
  PrimaryButton,
  Symbol,
} from "../../../shell/controls";
import { MenuButton } from "../../../shell/menu";
import { useNavigator } from "../../../shell/navigator";
import { toast } from "../../../shell/toast";
import { useReturnCode } from "./return-code";
import type { ConnectorVisit } from "./visit";

export function ConnectSheet({
  visit,
  name,
}: {
  readonly visit: ConnectorVisit;
  readonly name: string;
}) {
  const navigator = useNavigator();
  const step = useSyncExternalStore(visit.subscribe, visit.get);
  const closed = step.kind === "closed";
  useEffect(() => {
    if (closed) navigator.back();
  }, [closed, navigator]);
  return (
    <View style={styles.page}>
      {step.kind === "attempt" ? (
        <Attempt key={step.view.phase} view={step.view} name={name} />
      ) : step.kind === "failed" ? (
        <>
          <Status
            busy={false}
            line={step.failure.line}
            wrong={!step.failure.waitsForSomeone}
          />
          {step.failure.retry && (
            <PrimaryButton
              label={COPY.tryAgain}
              onPress={() => void visit.start()}
            />
          )}
          {step.failure.message !== null && (
            <CopyMessage message={step.failure.message} />
          )}
        </>
      ) : step.kind === "requested" ? (
        <Status
          busy={false}
          line={GITHUB_ACCOUNT_COPY.requested}
          wrong={false}
        />
      ) : (
        <Status busy line={COPY.checking(name)} wrong={false} />
      )}
    </View>
  );
}

function Status({
  busy,
  line,
  wrong,
}: {
  readonly busy: boolean;
  readonly line: string;
  readonly wrong: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.status}>
      {busy ? (
        <ActivityIndicator size="large" color={colors.muted} />
      ) : (
        <Symbol
          name={wrong ? "exclamationmark.circle" : "clock"}
          size={32}
          weight="light"
          color={wrong ? colors.danger : colors.muted}
        />
      )}
      <AppText
        kind="headline"
        accessibilityLiveRegion="polite"
        style={styles.center}
      >
        {line}
      </AppText>
    </View>
  );
}

function CopyMessage({ message }: { readonly message: string }) {
  return (
    <PrimaryButton
      kind="secondary"
      symbol="doc.on.doc"
      label={COPY.copyMessage}
      onPress={() => {
        copyText(message).then(
          () => toast({ tone: "success", message: COPY.copied }),
          () => haptic("error"),
        );
      }}
    />
  );
}

function Attempt({
  view,
  name,
}: {
  readonly view: ReturnView;
  readonly name: string;
}) {
  const [typing, setTyping] = useState(false);
  const phase = attemptPhase(view);
  if (phase === "failed") return null;
  if (typing && phase === "waiting")
    return <TypedCode view={view} name={name} back={() => setTyping(false)} />;
  const status = attemptStatus(view, phase, name, COPY.waiting(name));
  const notice = returnNotice(view);
  return (
    <>
      {phase === "choosing" ? null : (
        <Status
          busy={status.tone === "busy"}
          line={status.line}
          wrong={status.tone === "failed"}
        />
      )}
      {notice !== null && (
        <AppText
          kind="footnote"
          tone="error"
          accessibilityRole="alert"
          style={styles.center}
        >
          {notice}
        </AppText>
      )}
      <Actions view={view} type={() => setTyping(true)} />
    </>
  );
}

function Actions({
  view,
  type,
}: {
  readonly view: ReturnView;
  readonly type: () => void;
}) {
  const actions = returnActions(view);
  const limited = view.busy || view.copyLimit;
  switch (attemptPhase(view)) {
    case "waiting":
      return (
        <>
          <PrimaryButton
            label={COPY.openAgain}
            disabled={limited}
            onPress={actions.openAgain}
          />
          <MenuButton
            style={styles.trouble}
            items={[
              {
                title: COPY.copyLink,
                symbol: "link",
                disabled: limited,
                onPress: () => actions.submit({ kind: "copy" }),
              },
              {
                title: COPY.enterCode,
                symbol: "keyboard",
                disabled: view.busy,
                onPress: type,
              },
              // Linear's admin page never comes back. The next start avoids it.
              ...(view.catalogueId === "linear" && view.asksForEvents
                ? [
                    {
                      title: COPY.notAnAdmin,
                      symbol: "person" as const,
                      onPress: actions.restart,
                    },
                  ]
                : []),
            ]}
          >
            <Quiet label={COPY.havingTrouble} />
          </MenuButton>
        </>
      );
    case "browser-failed":
      return (
        <>
          <PrimaryButton
            label={COPY.tryAgain}
            disabled={limited}
            onPress={actions.openAgain}
          />
          <PrimaryButton
            kind="secondary"
            label={COPY.copyLink}
            disabled={limited}
            onPress={() => actions.submit({ kind: "copy" })}
          />
        </>
      );
    case "checking":
      return view.state.kind === "rereading" ? null : (
        <PrimaryButton
          kind="secondary"
          label={COPY.refresh}
          disabled={view.busy}
          onPress={actions.refresh}
        />
      );
    case "codes-spent":
      return (
        <PrimaryButton label={COPY.startAgain} onPress={actions.restart} />
      );
    case "cancel-failed":
      return (
        <PrimaryButton
          kind="secondary"
          label={COPY.cancelAgain}
          onPress={actions.cancel}
        />
      );
    case "choosing":
      return <Choices view={view} />;
    case "failed":
    case "opening":
    case "connecting":
    case "cancelling":
      return null;
  }
}

function Quiet({ label }: { readonly label: string }) {
  return (
    <View accessible accessibilityRole="button" style={styles.quiet}>
      <AppText kind="body" tone="muted">
        {label}
      </AppText>
    </View>
  );
}

/** The choice a connection stops for: a Jira site, or a GitHub account. */
function Choices({ view }: { readonly view: ReturnView }) {
  const { colors } = useAppearance();
  const { state } = view;
  const { submit } = returnActions(view);
  if (state.kind !== "sites" && state.kind !== "choose-github") return null;
  const rows =
    state.kind === "sites"
      ? state.sites.map(({ cloudId, name }) => ({
          key: cloudId,
          title: name,
          choose: () => submit({ kind: "jira", cloudId }),
        }))
      : [
          ...state.candidates.map(({ installationId, accountLogin }) => ({
            key: installationId,
            title: accountLogin,
            choose: () => submit({ kind: "github", installationId }),
          })),
          ...(state.allowAnother
            ? [
                {
                  key: "another",
                  title: GITHUB_ACCOUNT_COPY.another,
                  choose: () => submit({ kind: "github-another" }),
                },
              ]
            : []),
        ];
  return (
    <>
      <AppText kind="headline" accessibilityRole="header">
        {state.kind === "sites"
          ? "Choose a Jira site"
          : GITHUB_ACCOUNT_COPY.choose}
      </AppText>
      <View style={[styles.rows, { backgroundColor: colors.fill }]}>
        {rows.map((row, index) => (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            disabled={view.busy}
            onPress={() => {
              haptic("selection");
              row.choose();
            }}
            style={({ pressed }) => [
              styles.row,
              index > 0 && {
                borderTopColor: colors.border,
                borderTopWidth: StyleSheet.hairlineWidth,
              },
              (pressed || view.busy) && styles.dim,
            ]}
          >
            <AppText kind="body" style={styles.rowTitle}>
              {row.title}
            </AppText>
            <Symbol
              name="chevron.right"
              size={13}
              weight="semibold"
              color={colors.muted}
            />
          </Pressable>
        ))}
      </View>
    </>
  );
}

/** Where the code from the page's last step is typed. */
function TypedCode({
  view,
  name,
  back,
}: {
  readonly view: ReturnView;
  readonly name: string;
  readonly back: () => void;
}) {
  const { colors, dark } = useAppearance();
  const { shown, preview, type, submit } = useReturnCode(view);
  const recognised = preview?.kind === "verified";
  // What refused the last code stands until the person types another.
  const standing = shown === "" ? returnNotice(view) : null;
  const refusal = preview !== null && !recognised ? preview.line : standing;
  return (
    <>
      <AppText kind="subhead" tone="muted" style={styles.center}>
        {COPY.codeWarning}
      </AppText>
      <TextInput
        accessibilityLabel={COPY.returnCode}
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect={false}
        autoFocus
        clearButtonMode="while-editing"
        keyboardAppearance={dark ? "dark" : "light"}
        keyboardType="ascii-capable"
        placeholder="XXXX-XXXX"
        placeholderTextColor={colors.muted}
        returnKeyType="go"
        spellCheck={false}
        submitBehavior="submit"
        value={shown}
        onChangeText={type}
        onSubmitEditing={submit}
        style={[
          styles.code,
          {
            color: colors.text,
            backgroundColor: colors.fill,
            borderColor: refusal === null ? "transparent" : colors.danger,
          },
        ]}
      />
      {(recognised || refusal !== null) && (
        <AppText
          kind="footnote"
          tone={recognised ? "success" : "error"}
          accessibilityLiveRegion="polite"
          style={styles.center}
        >
          {recognised
            ? [name, preview.label].filter((part) => part !== null).join(" · ")
            : refusal}
        </AppText>
      )}
      <PrimaryButton
        label={COPY.connect}
        disabled={!recognised}
        onPress={submit}
      />
      <PrimaryButton kind="secondary" label={COPY.back} onPress={back} />
    </>
  );
}

const styles = StyleSheet.create({
  page: { gap: 14, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 28 },
  status: {
    alignItems: "center",
    gap: 14,
    paddingTop: 12,
    paddingBottom: 14,
  },
  center: { textAlign: "center" },
  trouble: { alignSelf: "center" },
  quiet: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  rows: { borderRadius: 18, borderCurve: "continuous", overflow: "hidden" },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  rowTitle: { flex: 1 },
  dim: { opacity: 0.45 },
  code: {
    minHeight: 56,
    borderRadius: 16,
    borderCurve: "continuous",
    borderWidth: 1,
    paddingHorizontal: 16,
    fontFamily: "Menlo",
    fontSize: 22,
    letterSpacing: 1.5,
    textAlign: "center",
  },
});
