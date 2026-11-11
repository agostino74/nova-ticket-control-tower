const RESPONSE_TARGET_HOURS: Record<string, number> = {
  "1 - Critical": 4,
  "2 - High": 8,
  "3 - Moderate": 24,
  "4 - Low": 72,
};

export function getSlaDueAt(openedAt: string, priority: string): string {
  return new Date(Date.parse(openedAt) + (RESPONSE_TARGET_HOURS[priority] ?? 24) * 60 * 60 * 1000).toISOString();
}
