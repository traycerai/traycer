import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Text, View } from "react-native";
import {
  messageFromError,
  normalizeStepUpCodeInput,
  STEP_UP_CODE_LENGTH,
  StepUpCanceledError,
  StepUpSignInAgainError,
  type StepUpPromptPurpose,
} from "@/lib/auth/step-up-prompt";
import { useAppearance } from "../../appearance";
import type { AccountReads } from "../accountReads";
import { Field, Group, MainButton, Note, Row } from "../controls";
import type { SettingsFrame } from "../frame";

/** The short-lived token a verified code returned, and when it stops working. */
export interface StepUp {
  readonly token: string;
  readonly expiresAt: number;
}

const expirySkewMs = 5_000;
const titles: Readonly<Record<StepUpPromptPurpose, string>> = {
  "session-revoke": "Verify session sign-out",
  "global-revoke": "Verify sign out everywhere",
};
const sent: Readonly<Record<StepUpPromptPurpose, string>> = {
  "session-revoke":
    "Enter the code sent to your email to continue signing out sessions.",
  "global-revoke":
    "Enter the code sent to your email before signing out every session.",
};

/**
 * Ask for an emailed code in a sheet. Rejects with the reference's own errors
 * when the person closes the sheet or goes to the web to sign in again.
 */
export function requestStepUp(
  frame: Pick<SettingsFrame, "present" | "back">,
  account: AccountReads,
  purpose: StepUpPromptPurpose,
  hasSavedEmail: boolean,
  stopsSandboxes: boolean,
): Promise<StepUp> {
  return new Promise((resolve, reject) => {
    const also =
      purpose === "global-revoke" && stopsSandboxes
        ? "This also stops your sandboxes and ends the work running on them."
        : null;
    frame.present({
      title: titles[purpose],
      detents: "fit",
      body: hasSavedEmail ? (
        <CodeSheet
          account={account}
          purpose={purpose}
          also={also}
          onVerified={(credential) => {
            resolve(credential);
            frame.back();
          }}
          onClosed={() => reject(new StepUpCanceledError())}
        />
      ) : (
        <SignInAgain
          also={also}
          onContinue={() => {
            reject(new StepUpSignInAgainError());
            frame.back();
            void Linking.openURL(`${account.platformUrl}/_/sessions`);
          }}
          onClosed={() => reject(new StepUpCanceledError())}
        />
      ),
    });
  });
}

function useClosed(onClosed: () => void) {
  const closed = useRef(onClosed);
  useEffect(() => () => closed.current(), []);
}

function SignInAgain({
  also,
  onContinue,
  onClosed,
}: {
  also: string | null;
  onContinue: () => void;
  onClosed: () => void;
}) {
  useClosed(onClosed);
  return (
    <>
      {also !== null && <Note>{also}</Note>}
      <MainButton
        label="Sign in again"
        busy={false}
        disabled={false}
        onPress={onContinue}
      />
    </>
  );
}

function CodeSheet({
  account,
  purpose,
  also,
  onVerified,
  onClosed,
}: {
  account: AccountReads;
  purpose: StepUpPromptPurpose;
  also: string | null;
  onVerified: (credential: StepUp) => void;
  onClosed: () => void;
}) {
  const { colors } = useAppearance();
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<"sending" | "sent" | "unsent">(
    "sending",
  );
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useClosed(onClosed);

  const send = useCallback(async () => {
    const answer = await account.requestStepUp();
    if (!live.current) return;
    setStatus(answer.kind === "ok" ? "sent" : "unsent");
    if (answer.kind !== "ok")
      setError(
        answer.kind === "unauthorized"
          ? "Sign in again to verify this action."
          : "Couldn't send a verification code. Try again.",
      );
  }, [account]);
  useEffect(() => {
    live.current = true;
    void send();
    return () => {
      live.current = false;
    };
  }, [send]);

  async function verify() {
    setError(null);
    setVerifying(true);
    try {
      const answer = await account.verifyStepUp(code);
      if (!live.current) return;
      if (answer.kind === "ok") {
        onVerified({
          token: answer.response.access_token,
          expiresAt:
            Date.now() + answer.response.expires_in * 1_000 - expirySkewMs,
        });
        return;
      }
      setError(
        answer.kind === "invalid"
          ? "Invalid or expired verification code."
          : answer.kind === "unauthorized"
            ? "Sign in again to verify this action."
            : "Couldn't verify that code. Try again.",
      );
    } catch (caught) {
      if (live.current) setError(messageFromError(caught));
    } finally {
      if (live.current) setVerifying(false);
    }
  }

  const busy = status === "sending" || verifying;
  const ready = status === "sent" && code.length === STEP_UP_CODE_LENGTH;
  return (
    <>
      <Note>
        {status === "sent"
          ? sent[purpose]
          : status === "sending"
            ? "Sending code"
            : "Couldn't send a code."}
        {also !== null && `\n${also}`}
      </Note>
      <Group>
        <Field
          label="Email code"
          value={code}
          onChange={(text) => setCode(normalizeStepUpCodeInput(text))}
          keyboard="number-pad"
          oneTimeCode
          disabled={status !== "sent" || busy}
        />
        <Row
          label="Resend code"
          symbol="arrow.clockwise"
          chevron={false}
          busy={status === "sending"}
          disabled={busy}
          onPress={() => {
            setError(null);
            setStatus("sending");
            void send();
          }}
        />
      </Group>
      {error !== null && (
        <View accessibilityRole="alert">
          <Text
            style={{ color: colors.error, fontSize: 13, paddingHorizontal: 16 }}
          >
            {error}
          </Text>
        </View>
      )}
      <MainButton
        label="Verify"
        busy={verifying}
        disabled={!ready || busy}
        onPress={() => void verify()}
      />
    </>
  );
}
