import { ADD_CREDIT_ON_WEBSITE, type BuyingOffer } from "./buying-offer";

/** What a Traycer server adds to a refusal over credits, telling the reader to buy. */
const TO_THE_BUYER: ReadonlyArray<string> = [
  "Purchase a credit bundle or upgrade to a credit-based plan to continue.",
  "Please purchase credits or upgrade your plan to continue using Traycer.",
];

/** The same, where somebody else has to buy. */
const TO_A_MEMBER: ReadonlyArray<string> = [
  "Ask an organization admin to purchase more credits.",
  "Please purchase more credits to continue using the service.",
  "If the team is also out of credit, they'll need to buy more.",
];

/**
 * `text`, a message from a Traycer server, with no more about buying than
 * `offer` lets this app say. Another company's message is left as it is.
 */
export function withinOffer(text: string, offer: BuyingOffer): string {
  if (offer === "link") return text;
  const worded = TO_THE_BUYER.reduce(
    (words, sentence) =>
      words.replace(sentence, offer === "words" ? ADD_CREDIT_ON_WEBSITE : ""),
    text,
  );
  return TO_A_MEMBER.reduce(
    (words, sentence) => words.replace(sentence, ""),
    worded,
  ).trim();
}
