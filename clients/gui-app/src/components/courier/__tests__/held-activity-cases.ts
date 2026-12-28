const cancellations = [
  { cancel: "newest", indices: [3] },
  { cancel: "middle", indices: [1] },
  { cancel: "oldest", indices: [0] },
  { cancel: "all but one", indices: [3, 2, 1] },
  { cancel: "all", indices: [3, 2, 1, 0] },
] as const;

export const heldActivityCases = (["Show all", "place"] as const).flatMap(
  (scope) =>
    (["one channel", "two channels", "two services"] as const).flatMap(
      (layout) =>
        cancellations.map((removal) => ({ scope, layout, ...removal })),
    ),
);

// The newest arrival is the tab's saved key. In Show all it can be the
// only arrival from its place. A place tab must ignore the other place.
export async function heldArrivals({
  scope,
  layout,
  indices,
}: (typeof heldActivityCases)[number]) {
  const { queuedOutside, DAY_ONE, ENG } =
    await import("./courier-outside-folds-support");
  function arrival(n: number, elsewhere: boolean) {
    const provider =
      elsewhere && layout === "two services" ? "discord" : "slack";
    const id = n === 4 ? "message-outside-held" : "message-other-" + n;
    const item = queuedOutside(id, "delivery-" + n, provider, DAY_ONE + n);
    if (item.message.kind !== "external")
      throw new Error("expected an external message");
    const place = elsewhere ? { ...ENG, id: "C-ops", name: "#ops" } : ENG;
    return {
      ...item,
      sender: { type: "user" as const, userId: "owner-1" },
      message: {
        ...item.message,
        sender: { provider, displayName: "Sender " + n },
        place: { ...place, message: id },
      },
    };
  }
  const mixed = layout !== "one channel";
  const items = [1, 2, 3, 4].map((n) =>
    arrival(n, mixed && scope === "Show all" && n !== 4),
  );
  const extra = mixed && scope === "place" ? [arrival(0, true)] : [];
  const cancelled = indices.map((i) => items[i]);
  const rest = items.filter((item) => !cancelled.includes(item));
  return {
    place: scope === "place" ? JSON.stringify(["slack", ENG.id]) : null,
    before: [...extra, ...items],
    after: [...extra, ...rest],
    cancelled,
    rest,
  };
}
