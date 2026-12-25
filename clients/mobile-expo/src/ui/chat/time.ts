/** Whether two times are close enough to stand under one label. */
export function samePeriod(a: number, b: number): boolean {
  return (
    Math.abs(b - a) < 5 * 60_000 &&
    new Date(a).toDateString() === new Date(b).toDateString()
  );
}
