type ContentBlock = {
  type?: unknown;
  text?: unknown;
};

// Extracts text from Anthropic-style content arrays (e.g., [{type: "text", text: "..."}])
function collectTextFromContent(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parts = value
    .map((entry) => {
      if (typeof entry === "string") {
        return entry;
      }
      if (entry && typeof entry === "object") {
        const block = entry as ContentBlock;
        if (block.type === "text" && typeof block.text === "string") {
          return block.text;
        }
      }
      return undefined;
    })
    .filter((entry): entry is string => Boolean(entry));
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function stringifyFallback(value: unknown): string {
  try {
    return JSON.stringify(value ?? "", null, 2);
  } catch {
    return String(value ?? "");
  }
}

export function normalizeOutboundText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value == null) {
    return "";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return collectTextFromContent(value) ?? stringifyFallback(value);
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.text === "string") {
      return record.text;
    }
    if (typeof record.message === "string") {
      return record.message;
    }
    if (typeof record.content === "string") {
      return record.content;
    }
    const contentText = collectTextFromContent(record.content);
    if (contentText) {
      return contentText;
    }
  }
  return stringifyFallback(value);
}
