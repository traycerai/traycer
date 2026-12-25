import { createContext, use, useEffect, type ReactNode, type Ref } from "react";
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from "react-native";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import type { DomainPatternRowsDraft } from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import type { SecretValueDraft } from "@/components/settings/secrets/use-secret-value-draft";
import { MAX_SECRET_DOMAIN_PATTERNS } from "@/lib/sandboxes/secret-domain-patterns";
import {
  reachesComputers,
  secretCustodySentence,
  type SecretAudience,
} from "@/lib/sandboxes/secrets-page-copy";
import { useAppearance } from "../../../appearance";
import { Group, Row, Symbol, Toggle } from "../../controls";
import { AgentSpinningDots } from "../render/ui/quiet";
import { Button } from "../render/ui/button";
import { DialogFooter, SheetBody } from "../render/ui/overlays";

/** What a row already says of its secret, above the form open on it. */
export const PanelLeadContext = createContext<ReactNode>(null);

export interface Submit {
  readonly label: string;
  readonly ready: boolean;
  readonly pending: boolean;
  readonly press: () => void;
}

/** A form over a secret: Cancel and its one action are the sheet's bar. */
export function FormSheet({
  title,
  subject,
  submit,
  onCancel,
  children,
}: {
  title: string;
  /** The secret it changes. */
  subject: string | null;
  submit: Submit;
  onCancel: () => void;
  children: ReactNode;
}) {
  const lead = use(PanelLeadContext);
  const { colors } = useAppearance();
  return (
    <SheetBody
      title={title}
      locked={submit.pending}
      close={onCancel}
      onShown={undefined}
      onClosed={nothing}
    >
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          disabled={submit.pending}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="default"
          disabled={submit.pending || !submit.ready}
          onClick={submit.press}
        >
          {submit.label}
          {submit.pending && (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          )}
        </Button>
      </DialogFooter>
      {subject !== null && (
        <Text style={[styles.mono, styles.subject, { color: colors.muted }]}>
          {subject}
        </Text>
      )}
      {lead}
      {children}
    </SheetBody>
  );
}
const nothing = () => {};

/** Why something was refused, on the page or under a group. */
export function Problem({ children }: { children: string }) {
  const { colors } = useAppearance();
  return (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.problem, { color: colors.error }]}
    >
      {children}
    </Text>
  );
}

/** Who a typed value reaches, where the environment's computers get it too. */
export function useCustody(audience: SecretAudience): string | null {
  const source = useConfigurationSource();
  const name = useConfigurationName();
  const personal =
    source.kind === "host" || source.configuration === "personal";
  return reachesComputers(audience)
    ? secretCustodySentence(personal, name, audience)
    : null;
}

/** The value of a secret: hidden as it is typed, and hidden again on leaving. */
export function ValueField({
  ref,
  draft,
  disabled,
  autoFocus,
  footer,
  onChange,
  onSubmit,
}: {
  ref: Ref<TextInputInstance> | undefined;
  draft: SecretValueDraft;
  disabled: boolean;
  autoFocus: boolean;
  footer: ReactNode;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const { colors } = useAppearance();
  const { setRevealed } = draft;
  useEffect(() => {
    // The app switcher keeps a picture of the screen.
    const held = AppState.addEventListener("change", (state) => {
      if (state !== "active") setRevealed(false);
    });
    return () => held.remove();
  }, [setRevealed]);
  return (
    <Group title="Value" footer={footer}>
      <View style={styles.field}>
        <TextInput
          ref={ref}
          accessibilityLabel="Value"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect={false}
          autoFocus={autoFocus}
          editable={!disabled}
          placeholder="Paste an API key or token"
          placeholderTextColor={colors.muted}
          secureTextEntry={!draft.revealed}
          spellCheck={false}
          submitBehavior="submit"
          textContentType="none"
          value={draft.value}
          onChangeText={onChange}
          onSubmitEditing={onSubmit}
          style={[
            styles.input,
            { color: colors.text },
            draft.revealed && styles.mono,
          ]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={draft.revealed ? "Hide value" : "Show value"}
          disabled={disabled}
          hitSlop={12}
          onPress={() => draft.setRevealed(!draft.revealed)}
          style={({ pressed }) => pressed && styles.pressed}
        >
          <Symbol
            name={draft.revealed ? "eye.slash" : "eye"}
            size={20}
            color={colors.muted}
          />
        </Pressable>
      </View>
    </Group>
  );
}

/** The domains a secret may be sent to, each with its subdomains or without. */
export function DomainRows({
  draft,
  disabled,
  firstRef,
}: {
  draft: DomainPatternRowsDraft;
  disabled: boolean;
  firstRef: Ref<TextInputInstance> | undefined;
}) {
  const { colors } = useAppearance();
  return (
    <>
      {draft.rows.map((row, index) => {
        const check = draft.evaluated.rows[index];
        return (
          <Group
            key={row.id}
            footer={
              check?.kind === "invalid" && (
                <Text style={{ color: colors.error }}>{check.message}</Text>
              )
            }
          >
            <View style={styles.field}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove pattern ${index + 1}`}
                disabled={disabled}
                hitSlop={12}
                onPress={() => draft.remove(row.id)}
                style={({ pressed }) => [
                  pressed && styles.pressed,
                  disabled && styles.dim,
                ]}
              >
                <Symbol
                  name="minus.circle.fill"
                  size={22}
                  color={colors.error}
                />
              </Pressable>
              <TextInput
                ref={index === 0 ? firstRef : undefined}
                accessibilityLabel={`Domain pattern ${index + 1}`}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus={draft.focusRowId === row.id}
                clearButtonMode="while-editing"
                editable={!disabled}
                keyboardType="url"
                placeholder="e.g. api.example.com"
                placeholderTextColor={colors.muted}
                spellCheck={false}
                value={row.value}
                onChangeText={(value) => draft.change(row.id, value)}
                style={[styles.input, styles.mono, { color: colors.text }]}
              />
              <View style={[styles.line, { backgroundColor: colors.border }]} />
            </View>
            <Toggle
              label="Include subdomains"
              value={check?.includeSubdomains === true}
              disabled={disabled || check?.canToggleSubdomains !== true}
              onChange={(on) => draft.toggleSubdomains(row.id, on)}
            />
          </Group>
        );
      })}
      {draft.rows.length < MAX_SECRET_DOMAIN_PATTERNS && (
        <Group>
          <Row
            label="Add pattern"
            symbol="plus"
            chevron={false}
            disabled={disabled}
            onPress={draft.add}
          />
        </Group>
      )}
    </>
  );
}

export const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 16,
  },
  input: { flex: 1, minHeight: 50, paddingVertical: 0, fontSize: 17 },
  mono: { fontFamily: "Menlo", fontSize: 15 },
  line: {
    position: "absolute",
    left: 50,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
  subject: { textAlign: "center", paddingHorizontal: 16 },
  problem: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16 },
  pressed: { opacity: 0.6 },
  dim: { opacity: 0.45 },
});
