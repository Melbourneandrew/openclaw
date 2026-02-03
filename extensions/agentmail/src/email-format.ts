function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildHtmlFromText(text: string): string {
  const escaped = escapeHtml(text);
  return `<pre style="white-space:pre-wrap">${escaped}</pre>`;
}
