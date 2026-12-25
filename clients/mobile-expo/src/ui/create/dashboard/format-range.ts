/**
 * The iPhone's engine has no `formatRange`, which the shared work history calls
 * for a run of revisions. This stands in for its one use: two month-day dates.
 */
function formatRange(
  this: Intl.DateTimeFormat,
  from: Date | number,
  to: Date | number,
): string {
  const first = this.format(from);
  const last = this.format(to);
  if (first === last) return first;
  const month = `${first.split(" ")[0]} `;
  return `${first} – ${last.startsWith(month) ? last.slice(month.length) : last}`;
}

if (!("formatRange" in Intl.DateTimeFormat.prototype))
  Object.defineProperty(Intl.DateTimeFormat.prototype, "formatRange", {
    value: formatRange,
  });
