import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  WebhookAdding,
  WebhookCard,
  WebhookCardAnswers,
  WebhookCardOutcome,
  WebhookNoKeyLine,
  type WebhookCardHeading,
} from "@/components/chat/segments/webhook/webhook-card";
import { WebhookRequest } from "@/components/chat/segments/webhook/webhook-request";
import { Button } from "@/components/ui/button";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * Webhooks in a conversation, one scene per approved screen, by the screen's
 * own name (`?scene=c-ask`): the card in each state and a request as its
 * sender wrote it, in the transcript's column.
 */

const ALERTS = {
  name: "Alerts",
  instruction: "Investigate each alert and tell me what broke.",
} as const;
const SIGNUPS = {
  name: "Signups",
  instruction: "Draft a welcome email for each new signup.",
} as const;

function card(
  heading: WebhookCardHeading,
  webhook: { readonly name: string; readonly instruction: string },
  children: ReactNode,
): ReactNode {
  return (
    <WebhookCard
      blockId="webhook-block"
      heading={heading}
      name={webhook.name}
      instruction={webhook.instruction}
      receiver={null}
      menu={null}
    >
      {children}
    </WebhookCard>
  );
}

function answer(label: string, variant: "ghost" | "outline" | "default") {
  return (
    <Button key={label} type="button" size="default-touch" variant={variant}>
      {label}
    </Button>
  );
}

function request(
  name: string,
  time: string,
  parts: Pick<
    Parameters<typeof WebhookRequest>[0],
    "title" | "fields" | "body"
  >,
): ReactNode {
  return (
    <div className="w-full max-w-lg min-w-0 rounded-xl border border-input bg-foreground/3 px-3.5 py-3">
      <WebhookRequest
        name={name}
        title={parts.title}
        fields={parts.fields}
        body={parts.body}
        time={<time>{time}</time>}
        senderFindUnitId={undefined}
        contentFindUnitId={undefined}
      />
    </div>
  );
}

const ANY_BODY =
  '{"monitor":{"name":"p95 latency","state":"alert"},"region":"eu-west","value":2.31,"tags":["web","search"],"window":{"from":"18:26","to":"18:31"},"run":88412}';

const ASK = (
  <WebhookCardAnswers>
    {answer("Not now", "ghost")}
    {answer("Always allow", "outline")}
    {answer("Allow", "default")}
  </WebhookCardAnswers>
);
const FAILED = (
  <WebhookCardOutcome
    tone="attention"
    text="Couldn’t add the webhook · no connection"
    action={answer("Try again", "outline")}
  />
);
const REMOVED = (
  <WebhookCardOutcome tone="quiet" text="Removed" action={null} />
);
const DISMISSED = (
  <WebhookCardOutcome tone="quiet" text="Dismissed" action={null} />
);
const NO_KEY = (
  <>
    <WebhookNoKeyLine />
    <WebhookCardAnswers>
      {answer("Not now", "ghost")}
      {answer("Allow", "default")}
    </WebhookCardAnswers>
  </>
);
const TURNED_DOWN = (
  <>
    <WebhookNoKeyLine />
    {DISMISSED}
  </>
);

const SCENES: Readonly<Record<string, ReactNode>> = {
  "c-ask": card("Add webhook", ALERTS, ASK),
  "c-adding": card("Add webhook", ALERTS, <WebhookAdding />),
  "s-addfail": card("Add webhook", ALERTS, FAILED),
  "c-url": card("Add webhook", SIGNUPS, NO_KEY),
  "c-notnow": card("Add webhook", SIGNUPS, TURNED_DOWN),
  "l-gone": card("Webhook removed", ALERTS, REMOVED),
  "c-propose": card(
    "Resume webhook",
    ALERTS,
    <WebhookCardAnswers>
      {answer("Not now", "ghost")}
      {answer("Resume", "default")}
    </WebhookCardAnswers>,
  ),
  "c-propose-yes": card(
    "Resume webhook",
    ALERTS,
    <WebhookCardOutcome tone="good" text="Resumed" action={null} />,
  ),
  "c-propose-no": card("Resume webhook", ALERTS, DISMISSED),
  "c-arrives": request("Alerts", "18:31", {
    title: "Checkout errors above 5%",
    fields: [
      { name: "Service", value: "web-checkout" },
      { name: "Status", value: "Triggered" },
    ],
    body: null,
  }),
  "e-any": (
    <>
      {request("Alerts", "18:31", {
        title: null,
        fields: [
          { name: "monitor.name", value: "p95 latency" },
          { name: "monitor.state", value: "alert" },
          { name: "region", value: "eu-west" },
          { name: "value", value: "2.31" },
        ],
        body: ANY_BODY,
      })}
      {request("Backups", "18:40", {
        title: null,
        fields: [],
        body: "Backup finished with 2 warnings",
      })}
    </>
  ),
};

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root was not found");
const name = new URLSearchParams(window.location.search).get("scene") ?? "";
if (!Object.hasOwn(SCENES, name)) throw new Error(`no scene ${name}`);

createRoot(root).render(
  <main className="min-h-screen bg-background text-foreground">
    <div
      data-testid="webhook-scene"
      className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4"
    >
      {SCENES[name]}
    </div>
  </main>,
);
