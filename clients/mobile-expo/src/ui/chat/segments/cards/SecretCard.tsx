import { type ComponentRef, useRef, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type {
  ChatRequestSecret,
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { SecretCardSave } from "@/components/chat/segments/request-secret-policy";
import { IconButton } from "../../../parts";
import { MONO } from "../../markdown/look";
import { useTranscriptState } from "../context";
import { Field } from "./choices";
import { SettledFacts, Undelivered } from "./delivery";
import {
  Ask,
  Buttons,
  CardButton,
  commit,
  OpenCard,
  refused,
  SettledCard,
  useCardColors,
  verdictOf,
  Why,
} from "./kit";
import { useOwnerName } from "./people";
import { useAnswerLink } from "./placements";
import { useSecretAnswer } from "./secret";
import { type RequestSession, useRequest } from "./session";

const label = "Secret request from the agent";
const mask = "••••••••••••";

/**
 * A secret the agent asked the person to save. The value lives only in the
 * open card until it is sent.
 */
export function SecretCard({
  stamp,
  secret,
  askedAt,
}: {
  stamp: ChatRequestStamp;
  secret: ChatRequestSecret;
  askedAt: number | null;
}) {
  const request = useRequest(stamp.requestId, "secret");
  const settlement = stamp.settlement ?? request.settlement;
  return settlement === null ? (
    <OpenSecret
      requestId={stamp.requestId}
      secret={secret}
      request={request}
      askedAt={askedAt}
    />
  ) : (
    <SettledSecret
      requestId={stamp.requestId}
      secret={secret}
      request={request}
      settlement={settlement}
    />
  );
}

function OpenSecret({
  requestId,
  secret,
  request,
  askedAt,
}: {
  requestId: string;
  secret: ChatRequestSecret;
  request: RequestSession<"secret">;
  askedAt: number | null;
}) {
  const colors = useCardColors();
  const ownerName = useOwnerName();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [pressed, setPressed] = useState<"save" | "skip" | null>(null);
  const { live, session } = request;
  const mayAnswer = live !== null && request.isOwner && request.supported;
  const answer = useSecretAnswer({
    requestId,
    name: secret.name,
    saved: session?.savedSecrets,
    enabled: mayAnswer,
  });
  const { view, telling, saving, problem } = answer;
  const { save, keep, checking } = view;
  const busy = request.busy || saving;
  const provide = (typed: string | null) => {
    const sent = session?.store
      .getState()
      .provideRequestSecret(requestId, typed);
    if (sent === null || sent === undefined) refused();
  };
  const submit = (to: SecretCardSave) => {
    if (busy) return;
    // Nothing to save yet: the field is where the value goes.
    if (value === "") {
      field.current?.focus();
      return;
    }
    commit();
    setPressed("save");
    if (to.kind === "this_machine") {
      provide(value);
      return;
    }
    void answer.save(to, value).then((saved) => {
      if (saved) setValue("");
      else refused();
    });
  };
  const actions = !mayAnswer ? (
    live !== null && !request.isOwner ? (
      <Why>{`Only ${ownerName ?? "the chat owner"} can answer this.`}</Why>
    ) : null
  ) : (
    <Buttons
      main={
        keep !== null ? (
          <CardButton
            label="Keep the saved one"
            look="primary"
            busy={false}
            disabled={busy}
            symbol={null}
            press={() => {
              commit();
              answer.keep(keep);
            }}
          />
        ) : save !== null || checking ? (
          <CardButton
            label="Save"
            look="primary"
            busy={checking || (busy && pressed === "save")}
            disabled={busy || save === null}
            symbol={null}
            press={() => save !== null && submit(save)}
          />
        ) : null
      }
      others={
        <>
          {keep !== null && save !== null ? (
            <CardButton
              label="Replace"
              look="secondary"
              busy={busy && pressed === "save"}
              disabled={busy}
              symbol={null}
              press={() => submit(save)}
            />
          ) : null}
          {view.retry ? (
            <CardButton
              label="Retry"
              look="secondary"
              busy={false}
              disabled={false}
              symbol={null}
              press={answer.retry}
            />
          ) : null}
          <CardButton
            label="Skip"
            look="plain"
            busy={busy && pressed === "skip"}
            disabled={busy}
            symbol={null}
            press={() => {
              commit();
              setPressed("skip");
              provide(null);
            }}
          />
        </>
      }
    />
  );
  return (
    <OpenCard
      label={label}
      kind="Secret"
      waiting={mayAnswer && !telling}
      at={askedAt}
      aside={null}
      footer={telling ? null : actions}
    >
      <SecretAsk secret={secret} />
      {telling ? (
        <View accessibilityLiveRegion="polite" style={styles.telling}>
          <Why>Saved. Telling the agent…</Why>
          <ActivityIndicator size="small" color={colors.muted} />
        </View>
      ) : mayAnswer ? (
        <>
          {save === null ? null : (
            <View>
              <Field
                ref={field}
                accessibilityLabel={`Value for ${secret.name}`}
                placeholder="Value"
                value={value}
                editable={!busy}
                secureTextEntry={!shown}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                textContentType="none"
                returnKeyType="done"
                onChangeText={setValue}
                onSubmitEditing={() => submit(save)}
                style={[styles.value, shown && styles.mono]}
              />
              <View style={styles.eye}>
                <IconButton
                  symbol={shown ? "eye.slash" : "eye"}
                  label={shown ? "Hide value" : "Show value"}
                  size={17}
                  tone="muted"
                  onPress={() => setShown(!shown)}
                />
              </View>
            </View>
          )}
          {problem === null ? null : (
            <Text
              accessibilityRole="alert"
              style={[styles.problem, { color: colors.danger }]}
            >
              {problem}
            </Text>
          )}
          {view.lines.map((line) => (
            <Why key={line}>{line}</Why>
          ))}
        </>
      ) : null}
    </OpenCard>
  );
}

function SettledSecret({
  requestId,
  secret,
  request,
  settlement,
}: {
  requestId: string;
  secret: ChatRequestSecret;
  request: RequestSession<"secret">;
  settlement: ChatRequestSettlement;
}) {
  const colors = useCardColors();
  const { focused } = useTranscriptState();
  const ownerName = useOwnerName();
  const link = useAnswerLink(requestId, settlement);
  return (
    <SettledCard
      label={label}
      kind="Secret"
      verdict={verdictOf(settlement.outcome)}
      subject={secret.name}
      mono
      at={settlement.at}
      link={link}
      notice={
        <Undelivered
          requestId={requestId}
          undelivered={request.live !== null}
          request={request}
        />
      }
    >
      <SecretAsk secret={secret} />
      {settlement.outcome === "provided" ? (
        <Text
          accessibilityLabel="Saved value, hidden"
          style={[styles.mask, { color: colors.muted }]}
        >
          {mask}
        </Text>
      ) : null}
      {focused ? null : (
        <SettledFacts
          settlement={settlement}
          isOwner={request.isOwner}
          ownerName={ownerName}
          toldAt={request.toldAt}
        />
      )}
    </SettledCard>
  );
}

function SecretAsk({ secret }: { secret: ChatRequestSecret }) {
  return (
    <>
      <Ask>
        {"The agent needs "}
        <Text style={styles.mono}>{secret.name}</Text>
      </Ask>
      {secret.reason === "" ? null : <Why>{secret.reason}</Why>}
    </>
  );
}

const styles = StyleSheet.create({
  telling: { flexDirection: "row", alignItems: "center", gap: 8 },
  value: { paddingRight: 48 },
  mono: { fontFamily: MONO },
  eye: {
    position: "absolute",
    right: 2,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  problem: { fontSize: 13, lineHeight: 18 },
  mask: { fontSize: 17, lineHeight: 22, letterSpacing: 1 },
});
