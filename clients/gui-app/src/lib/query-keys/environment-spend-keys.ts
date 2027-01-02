export const spendKeys = {
  person: (userId: string) => ["environment-spend", userId] as const,
  usage: (userId: string, scope: object) =>
    [...spendKeys.person(userId), scope] as const,
};
