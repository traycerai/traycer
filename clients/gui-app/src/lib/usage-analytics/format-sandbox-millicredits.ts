/** Display sandbox amounts at their native millicredit precision. */
export function formatSandboxMillicredits(millicredits: number): string {
  const amount = (Math.abs(millicredits) / 1000).toFixed(3);
  return `${millicredits < 0 ? "-" : ""}$${amount.endsWith("0") ? amount.slice(0, -1) : amount}`;
}
