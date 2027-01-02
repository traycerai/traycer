import {
  useEffect,
  useEffectEvent,
  useId,
  useState,
  useRef,
  useLayoutEffect,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useOpenLink } from "@/lib/links/open-link";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  openCloud,
  useEnvironmentCloud,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import { ItemFailure, ReachPreview } from "./item-sharing";
import { canShare, type ItemContext, useItemWrite } from "./scoped-items";
import { itemScope, type Item } from "./scoped-item-intent";
import {
  finishProfile,
  previewProfile,
  startProfile,
  type ProfileReview,
  type ProfileAnswer,
} from "./scoped-profile-replacement";

interface Props {
  ctx: ItemContext;
  item: Item;
  complete: boolean;
  expectedAccount: string | null;
  close: () => void;
}

export function ProfileReplacement({
  ctx,
  item,
  complete,
  expectedAccount,
  close,
}: Props) {
  const [shared, choose] = useState(false);
  const [input, setInput] = useState<ProfileReview | null>(null);
  const [failed, setFailed] = useState(false);
  const source = useEnvironmentCloud();
  const slot = useWriteSlot<"preview">();
  const scope = itemScope(item, ctx.home.id);
  const sharedAllowed =
    item.state === "following" &&
    complete &&
    scope.kind !== "here" &&
    canShare(ctx, scope);
  const preview = async () => {
    if (shared && !sharedAllowed) return;
    const release = slot.take("preview");
    if (!release) return;
    setFailed(false);
    const perform = async () => {
      setInput(
        await previewProfile(openCloud(source), ctx, item, {
          shared,
          expectedAccount,
        }),
      );
    };
    await perform()
      .catch(() => setFailed(true))
      .finally(release);
  };
  if (input)
    return <SignIn ctx={ctx} item={item} input={input} close={close} />;
  return (
    <div className="grid gap-3 text-ui-sm">
      <RadioGroup
        aria-label="Where should the new value apply?"
        value={shared ? "shared" : "here"}
        onValueChange={(value) => choose(value === "shared")}
        disabled={slot.holder !== null}
      >
        {scope.kind !== "here" ? (
          <Label variant="option">
            <RadioGroupItem value="shared" disabled={!sharedAllowed} />
            Change everywhere it is shared
          </Label>
        ) : null}
        <Label variant="option">
          <RadioGroupItem value="here" />
          Only in {ctx.home.name}
        </Label>
      </RadioGroup>
      {failed ? <ItemFailure retry={null} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={slot.holder !== null}
          onClick={() => void preview()}
        >
          Review
        </Button>
      </div>
    </div>
  );
}

type Pending = Exclude<ProfileAnswer, { kind: "verified" }>;

function SignIn({
  ctx,
  item,
  input,
  close,
}: Omit<Props, "complete" | "expectedAccount"> & { input: ProfileReview }) {
  const [answer, setAnswer] = useState<ProfileAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const source = useEnvironmentCloud();
  const slot = useWriteSlot<"start" | "verify">();
  const write = useItemWrite(ctx, item);
  const openLink = useOpenLink();
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const blocked = slot.holder !== null || write.locked;
  const advance = async (attempt: Pending | null, code: string | null) => {
    const release = slot.take(attempt ? "verify" : "start");
    if (!release) return;
    setFailed(false);
    const perform = async () => {
      const cloud = openCloud(source);
      const next = attempt
        ? await finishProfile(cloud, ctx, input, { attempt, code })
        : await startProfile(cloud, ctx, input);
      if (!active.current) return;
      setAnswer(next);
      if (!attempt && next.kind !== "verified")
        void openLink(next.url, "auth", null);
    };
    await perform()
      .catch(() => setFailed(true))
      .finally(release);
  };
  const poll = useEffectEvent(
    (attempt: Pending) => void advance(attempt, null),
  );
  useEffect(() => {
    if (answer?.kind !== "device_auth" || failed || blocked) return;
    const timer = window.setTimeout(() => poll(answer), answer.intervalMs);
    return () => window.clearTimeout(timer);
  }, [answer, failed, blocked]);
  const handOver = useEnvironmentHandOver();
  const saved = () => {
    handOver(ctx.home.id);
    close();
  };
  const retry = async () => {
    if (await write.save(null, undefined)) saved();
  };
  const apply = async () => {
    if (answer?.kind !== "verified" || blocked) return;
    if (await write.save(input.review, answer.signInAuthorization)) saved();
  };
  return (
    <div className="grid gap-3 text-ui-sm">
      <ReachPreview ctx={ctx} review={input.review} />
      {answer && answer.kind !== "verified" ? (
        <PendingSignIn
          attempt={answer}
          blocked={blocked}
          submit={(code) => void advance(answer, code)}
        />
      ) : null}
      {failed ? (
        <ItemFailure
          retry={
            answer?.kind === "device_auth"
              ? () => void advance(answer, null)
              : null
          }
        />
      ) : null}
      {write.error ? (
        <ItemFailure retry={write.retry ? () => void retry() : null} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={blocked} onClick={close}>
          Cancel
        </Button>
        {answer === null ? (
          <Button
            size="sm"
            disabled={blocked}
            onClick={() => void advance(null, null)}
          >
            Sign in again
          </Button>
        ) : null}
        {answer?.kind === "verified" ? (
          <Button size="sm" disabled={blocked} onClick={() => void apply()}>
            Apply
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function PendingSignIn({
  attempt,
  blocked,
  submit,
}: {
  attempt: Pending;
  blocked: boolean;
  submit: (code: string) => void;
}) {
  const id = useId();
  const openLink = useOpenLink();
  const [code, setCode] = useState("");
  return (
    <div className="grid gap-2">
      {attempt.kind === "device_auth" ? (
        <code className="select-all">{attempt.code}</code>
      ) : (
        <>
          <Label htmlFor={id}>Paste the code</Label>
          <Input
            id={id}
            value={code}
            type="password"
            autoComplete="off"
            maxLength={4096}
            spellCheck={false}
            onChange={(event) => setCode(event.target.value)}
          />
          <Button
            size="sm"
            disabled={blocked || !code.trim()}
            onClick={() => {
              submit(code.trim());
              setCode("");
            }}
          >
            Submit
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="outline"
        onClick={() => void openLink(attempt.url, "auth", null)}
      >
        Reopen sign-in page
      </Button>
    </div>
  );
}
