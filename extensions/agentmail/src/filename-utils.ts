// Extracts filename from URL or generates fallback based on content type
export function guessFilenameFromUrl(
  url: string,
  contentType?: string
): string {
  // Try to extract from URL path
  try {
    const parsed = new URL(url);
    const candidate = parsed.pathname.split("/").filter(Boolean).pop();
    if (candidate) {
      return decodeURIComponent(candidate);
    }
  } catch {
    // Ignore URL parse errors
  }

  // Fallback based on content type
  if (contentType?.includes("png")) {
    return "attachment.png";
  }
  if (contentType?.includes("jpeg") || contentType?.includes("jpg")) {
    return "attachment.jpg";
  }
  if (contentType?.includes("gif")) {
    return "attachment.gif";
  }
  if (contentType?.includes("pdf")) {
    return "attachment.pdf";
  }

  return "attachment.bin";
}
