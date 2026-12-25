/**
 * Tasks shared out over requests of at most `limit`. A request whose tasks
 * are all still wanted is the same array, so its stream is left alone, and a
 * new task joins the last request with room.
 */
export function nextRequests(
  held: readonly (readonly string[])[],
  taskIds: ReadonlySet<string>,
  limit: number,
): readonly (readonly string[])[] {
  const placed = new Set<string>();
  const requests = held.flatMap((request) => {
    const kept = request.filter((taskId) => taskIds.has(taskId));
    for (const taskId of kept) placed.add(taskId);
    if (kept.length === 0) return [];
    return [kept.length === request.length ? request : kept];
  });
  let waiting = [...taskIds].filter((taskId) => !placed.has(taskId));
  const last = requests.at(-1);
  if (last !== undefined && last.length < limit && waiting.length > 0) {
    const room = limit - last.length;
    requests[requests.length - 1] = [...last, ...waiting.slice(0, room)];
    waiting = waiting.slice(room);
  }
  for (let from = 0; from < waiting.length; from += limit)
    requests.push(waiting.slice(from, from + limit));
  return requests;
}
