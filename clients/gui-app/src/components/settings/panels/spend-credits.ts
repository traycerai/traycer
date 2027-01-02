// The wire uses millionths of a credit. A limit may exceed the safe integer range.
const scale = 1_000_000n;

export function credits(raw: string): string {
  const units = BigInt(raw);
  const fraction = (units % scale)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/u, "");
  return String(units / scale) + (fraction ? "." + fraction : "");
}

export function spendProgress(total: string, limit: string | null) {
  if (limit === null) return null;
  const used = BigInt(total);
  const cap = BigInt(limit);
  const reached = used >= cap;
  return {
    reached,
    warned: used * 5n >= cap * 4n,
    percent: reached ? 100 : Number((used * 100n) / cap),
    left: credits(String(reached ? 0n : cap - used)),
    over: used > cap ? credits(String(used - cap)) : null,
  };
}
