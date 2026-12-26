interface ServiceRead {
  readonly failed?: readonly string[] | undefined;
}

export function serviceUnread(
  answer: ServiceRead | null | undefined,
  service: string,
): boolean {
  return answer?.failed?.includes(service) === true;
}

/** Only an explicit failure keeps an old entry. A successful omission removes it. */
export function mergeServices<T extends { readonly provider: string }>(
  answer: ServiceRead,
  entries: readonly T[],
  previous: readonly T[] | null | undefined,
): T[] {
  return [
    ...entries,
    ...(previous?.filter(({ provider }) => serviceUnread(answer, provider)) ??
      []),
  ];
}
