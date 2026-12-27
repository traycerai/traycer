import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { PlacesList } from "@/components/task-bots/bot-triggers/places-picker";
import {
  FailedLine,
  LoadingLine,
} from "@/components/task-bots/bot-triggers/read-lines";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { placeId, placesIn } from "@/hooks/bot-triggers/shared-trigger-places";
import {
  useBotTriggerWholeOptions,
  useNextPages,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";

/** One opening belongs to the bot, account and sign-in that were pressed. */
export function PagerDutyServiceChoice(props: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly saving: boolean;
  readonly onBack: () => void;
  readonly onPick: (id: string | null) => Promise<void>;
}) {
  const { bot, installKey, saving, onPick, onBack } = props;
  const viewer = useBotConnectorViewer();
  const [origin] = useState({ bot, installKey, viewer });
  const current =
    usageBotKey(bot) === usageBotKey(origin.bot) &&
    installKey === origin.installKey &&
    viewer.client === origin.viewer.client &&
    viewer.userId === origin.viewer.userId &&
    viewer.signIn?.session === origin.viewer.signIn?.session;
  const scope = useBotTriggerWholeOptions({
    bot,
    installKey,
    provider: "pagerduty",
    scopeKind: "service",
    enabled: current,
    opening: useId(),
    rereads: false,
  });
  useNextPages(scope, current);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (isCoarsePointer() || document.activeElement === document.body)
      back.current?.focus();
  }, []);
  const options = placesIn(scope.options);
  // Only the first answer may add without a second press. A retry or a later
  // page must never turn a visible list into a write.
  const [choosing, setChoosing] = useState(false);
  const first = useRef(true);
  const read = !["loading", "closed"].includes(scope.status);
  const only =
    scope.status === "ready" &&
    !scope.refreshing &&
    scope.whole !== null &&
    options.length === 1
      ? placeId(options[0].key)
      : null;
  if (read && only === null && !choosing) setChoosing(true);
  const finish = useEffectEvent((id: string) => onPick(id));
  const leave = useEffectEvent(onBack);
  useEffect(() => {
    if (!current) {
      leave();
      return;
    }
    if (choosing || only === null || !first.current) return;
    first.current = false;
    void finish(only).finally(() => setChoosing(true));
  }, [current, choosing, only]);
  const content = () => {
    if (!current || scope.status === "not_connected")
      return <FailedLine text="PagerDuty disconnected" className="px-3 py-2" />;
    if (choosing)
      return (
        <PlacesList
          kind="service"
          scope={scope}
          disabled={saving}
          onPick={(id) => void onPick(id)}
        />
      );
    return saving ? null : (
      <LoadingLine text="Loading services" className="px-3 py-2" />
    );
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-2">
        <h2 className="text-ui-sm font-medium">
          {choosing ? "Which service?" : "PagerDuty"}
        </h2>
        {saving ? (
          <AgentSpinningDots
            className="ml-auto"
            testId="bot-trigger-adding"
            variant={undefined}
          />
        ) : null}
        <Button
          ref={back}
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:min-h-11"
          disabled={saving}
          onClick={onBack}
        >
          Back
        </Button>
      </div>
      {content()}
    </div>
  );
}
