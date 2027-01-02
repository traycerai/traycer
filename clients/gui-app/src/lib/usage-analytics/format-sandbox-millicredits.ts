const AMOUNT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
});

/** Display sandbox amounts at their native millicredit precision. */
export function formatSandboxMillicredits(millicredits: number): string {
  return AMOUNT.format(millicredits / 1000);
}
