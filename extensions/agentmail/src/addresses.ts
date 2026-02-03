function stripPrefix(value: string): string {
  return value.replace(/^(agentmail|email):/i, "");
}

export function normalizeEmailAddress(raw?: string | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = stripPrefix(raw.trim())
    .replace(/^mailto:/i, "")
    .trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.toLowerCase();
}

export function normalizeEmailTarget(raw?: string | null): string | undefined {
  const normalized = normalizeEmailAddress(raw);
  return normalized ?? undefined;
}
