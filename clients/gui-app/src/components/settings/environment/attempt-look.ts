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
  // 44px tall on a narrow column, where it is tapped.
  card: { size: "sm", className: "@max-md:min-h-11" },
};
