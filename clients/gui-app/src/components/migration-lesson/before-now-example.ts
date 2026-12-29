import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  beforeNowPairs,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";

function look(
  shape: string,
  color: string,
  eyewear: string,
  accessory: string,
): ChatAppearance {
  return { mark: { kind: "mascot", shape }, color, eyewear, accessory };
}

/** The face that stands for "a bot" where no chat of the person is meant. */
export const EXAMPLE_BOT_LOOK = look("ghost", "#a78bf0", "shades", "none");

function bot(
  id: string,
  name: string,
  appearance: ChatAppearance,
  wasUnder: string | null,
): BeforeNowChat {
  return {
    id,
    name,
    appearance,
    wasUnder,
    kind: "bot",
    isUnder: null,
    threadOf: null,
    isNew: false,
    isArchived: false,
  };
}

function worker(id: string, name: string, under: string): BeforeNowChat {
  return {
    id,
    name,
    appearance: null,
    wasUnder: under,
    kind: "worker",
    isUnder: under,
    threadOf: null,
    isNew: false,
    isArchived: false,
  };
}

/** The example task: no chat of the person, so nothing is read for it. */
export const EXAMPLE_PAIRS = beforeNowPairs([
  bot("plan", "Plan the Stripe move", EXAMPLE_BOT_LOOK, null),
  worker("handler", "Webhook handler", "plan"),
  worker("tests", "Webhook tests", "handler"),
  worker("cart", "Cart totals service", "plan"),
  bot(
    "btw",
    "BTW - what is an idempotency key",
    look("sun", "#4fc3c8", "none", "none"),
    "plan",
  ),
  bot(
    "checkout",
    "Checkout page redesign",
    look("flame", "#e3ad55", "none", "none"),
    null,
  ),
  worker("review", "Review the payment form", "checkout"),
  bot("load", "Load test", look("capsule", "#63c58e", "none", "sprout"), null),
  bot(
    "refund",
    "Refund edge cases",
    look("cat", "#ee7fb6", "glasses", "none"),
    null,
  ),
]);
