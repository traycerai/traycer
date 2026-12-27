import { REQUEST_TARGET } from "@/components/chat/segments/request-look";

/** Where a connection's controls stand: a row of the list, or a card in a chat. */
export type AttemptLook = "row" | "card";

/** What each place gives its buttons. */
export const ATTEMPT_LOOKS: Readonly<
  Record<
    AttemptLook,
    {
      readonly size: "default-touch" | "sm";
      readonly className: string | undefined;
    }
  >
> = {
  row: { size: "default-touch", className: undefined },
  card: { size: "sm", className: REQUEST_TARGET },
};
