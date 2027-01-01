// Share each formatter only through a synchronous batch of rows. A later
// render picks up changes to the system locale and time zone.
export function createLocalDateFormatter(
  options: Intl.DateTimeFormatOptions,
): (date: Date) => string {
  let formatter: Intl.DateTimeFormat | undefined;
  return (date) => {
    if (Number.isNaN(date.getTime())) return date.toString();
    if (formatter === undefined) {
      formatter = new Intl.DateTimeFormat(undefined, options);
      queueMicrotask(() => {
        formatter = undefined;
      });
    }
    return formatter.format(date);
  };
}
