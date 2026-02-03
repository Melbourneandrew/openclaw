import type { IncomingMessage, ServerResponse } from "node:http";
import crypto from "node:crypto";
import { resolveAgentMailAccount } from "./accounts.js";
import { normalizeEmailAddress } from "./addresses.js";
import { getAgentMailClient } from "./client.js";
import { buildHtmlFromText } from "./email-format.js";
import { guessFilenameFromUrl } from "./filename-utils.js";
import { normalizeOutboundText } from "./message-normalize.js";
import { getAgentMailRuntime } from "./runtime.js";

const DEFAULT_MEDIA_MAX_MB = 10;
const MAX_WEBHOOK_BYTES = 2 * 1024 * 1024;

type AgentMailWebhookAttachment = {
  attachment_id: string;
  filename?: string;
  content_type?: string;
  size?: number;
};

type AgentMailWebhookMessage = {
  inbox_id?: string;
  thread_id?: string;
  message_id?: string;
  from?: Array<{ name?: string; email?: string }> | string;
  to?: Array<{ name?: string; email?: string }> | string[];
  subject?: string;
  text?: string;
  extracted_text?: string;
  html?: string;
  extracted_html?: string;
  labels?: string[];
  attachments?: AgentMailWebhookAttachment[];
  created_at?: string;
};

type AgentMailWebhookEvent = {
  type?: string;
  event_type?: string;
  event_id?: string;
  message?: AgentMailWebhookMessage;
};

type WebhookTarget = {
  accountId: string;
  secret: string;
  path: string;
};

const webhookTargets = new Map<string, WebhookTarget[]>();

function normalizeWebhookPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "/";
  }
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (withSlash.length > 1 && withSlash.endsWith("/")) {
    return withSlash.slice(0, -1);
  }
  return withSlash;
}

export function registerAgentMailWebhookTarget(
  target: WebhookTarget
): () => void {
  const key = normalizeWebhookPath(target.path);
  const normalizedTarget = { ...target, path: key };
  const existing = webhookTargets.get(key) ?? [];
  const next = [...existing, normalizedTarget];
  webhookTargets.set(key, next);
  return () => {
    const updated = (webhookTargets.get(key) ?? []).filter(
      (entry) => entry !== normalizedTarget
    );
    if (updated.length > 0) {
      webhookTargets.set(key, updated);
    } else {
      webhookTargets.delete(key);
    }
  };
}

async function readRawBody(req: IncomingMessage, maxBytes: number) {
  const chunks: Buffer[] = [];
  let total = 0;
  return await new Promise<{ ok: boolean; value?: Buffer; error?: string }>(
    (resolve) => {
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          resolve({ ok: false, error: "payload too large" });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        resolve({ ok: true, value: Buffer.concat(chunks) });
      });
      req.on("error", (err) => {
        resolve({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  );
}

function normalizeSignature(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("sha256=")) {
    return trimmed.slice(7).trim();
  }
  if (trimmed.includes("=") && trimmed.includes(",")) {
    const parts = trimmed.split(",").map((part) => part.trim());
    const pairs = new Map(
      parts
        .map((part) => part.split("="))
        .filter((entry) => entry.length === 2)
        .map(([key, value]) => [key.trim().toLowerCase(), value.trim()])
    );
    const candidate =
      pairs.get("v1") ??
      pairs.get("signature") ??
      pairs.get("sig") ??
      pairs.get("sha256");
    if (candidate) {
      return candidate;
    }
  }
  return trimmed;
}

function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function normalizeBase64Signature(signature: string): string {
  return signature.replace(/-/g, "+").replace(/_/g, "/");
}

function decodeWebhookSecret(secret: string): Buffer {
  const trimmed = secret.trim();
  if (trimmed.startsWith("whsec_")) {
    const encoded = trimmed.slice("whsec_".length);
    return Buffer.from(encoded, "base64");
  }
  return Buffer.from(trimmed);
}

// Parses Svix signature header (handles "v1 <sig>", "v1=<sig>", and "v1,<sig>" formats)
function parseSvixSignatures(raw?: string): string[] {
  if (!raw) {
    return [];
  }
  const parts = raw
    .split(/\s+/)
    .flatMap((entry) => entry.split(";"))
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter(Boolean);
  const signatures: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const maybeKey = parts[i]?.toLowerCase();
    const maybeValue = parts[i + 1];
    if (maybeKey === "v1" && maybeValue) {
      signatures.push(maybeValue);
      continue;
    }
    if (maybeKey?.startsWith("v1=")) {
      signatures.push(maybeKey.slice(3));
    }
  }
  // Fallback: handle comma-separated format "v1,signature"
  if (signatures.length === 0 && raw.includes("v1,")) {
    const fallback = raw
      .split("v1,")
      .slice(1)
      .map((entry) => entry.split(/[,\s;]/)[0]?.trim())
      .filter(Boolean);
    return fallback;
  }
  return signatures;
}

function verifySvixSignature(params: {
  payload: Buffer;
  signatureHeader?: string;
  msgId?: string;
  timestamp?: string;
  secret: string;
}): boolean {
  const { payload, signatureHeader, msgId, timestamp, secret } = params;
  if (!signatureHeader || !msgId || !timestamp) {
    return false;
  }
  const toSign = `${msgId}.${timestamp}.${payload.toString("utf8")}`;
  const key = decodeWebhookSecret(secret);
  const digest = crypto
    .createHmac("sha256", key)
    .update(toSign)
    .digest("base64");
  const normalized = normalizeBase64Signature(digest);
  const signatures = parseSvixSignatures(signatureHeader);
  return signatures.some((sig) =>
    safeEqual(normalizeBase64Signature(sig), normalized)
  );
}

function verifySignature(
  payload: Buffer,
  signature: string,
  secret: string
): boolean {
  const normalized = normalizeSignature(signature);
  if (!normalized) {
    return false;
  }
  const digest = crypto.createHmac("sha256", secret).update(payload).digest();
  const expectedHex = digest.toString("hex");
  if (safeEqual(normalized, expectedHex)) {
    return true;
  }
  const expectedBase64 = digest.toString("base64");
  const normalizedBase64 = normalizeBase64Signature(normalized);
  return safeEqual(normalizedBase64, expectedBase64);
}

function parseWebhookEvent(payload: Buffer): AgentMailWebhookEvent | null {
  try {
    const raw = payload.toString("utf8");
    if (!raw.trim()) {
      return null;
    }
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") {
      return null;
    }
    return data as AgentMailWebhookEvent;
  } catch {
    return null;
  }
}

function stripHtmlToText(html?: string): string | undefined {
  if (!html) {
    return undefined;
  }
  const normalized = html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized || undefined;
}

function parseEmailHeader(
  raw?: string | null
): { name?: string; email?: string } | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const match = trimmed.match(/^(.*)<([^>]+)>$/);
  if (match) {
    const name = match[1]?.trim().replace(/^"|"$/g, "") || undefined;
    const email = match[2]?.trim();
    return { name, email };
  }
  return { email: trimmed };
}

function resolveSender(
  message: AgentMailWebhookMessage
): { name?: string; email?: string } | null {
  const from = message.from;
  if (Array.isArray(from)) {
    return from[0] ?? null;
  }
  if (typeof from === "string") {
    return parseEmailHeader(from);
  }
  return null;
}

function isSenderAllowed(senderEmail: string, allowFrom: string[]): boolean {
  if (allowFrom.some((entry) => entry.trim() === "*")) {
    return true;
  }
  const normalizedSender = normalizeEmailAddress(senderEmail);
  if (!normalizedSender) {
    return false;
  }
  return allowFrom.some(
    (entry) => normalizeEmailAddress(entry) === normalizedSender
  );
}

// Extracts email addresses from TO/CC field (handles arrays of objects, arrays of strings, or single strings)
function extractRecipients(
  field?: Array<{ name?: string; email?: string }> | string[]
): string[] {
  if (!field || !Array.isArray(field)) {
    return [];
  }
  return field
    .map((entry) => {
      if (typeof entry === "string") {
        // Parse "Display Name <email@domain.com>" format
        const parsed = parseEmailHeader(entry);
        return normalizeEmailAddress(parsed?.email ?? entry);
      }
      if (entry && typeof entry === "object") {
        const email = (entry as { email?: string }).email;
        return normalizeEmailAddress(email);
      }
      return null;
    })
    .filter((email): email is string => Boolean(email));
}

// Generates stable group ID from sorted recipient list (fallback when thread_id is missing)
function generateGroupIdFromRecipients(recipients: string[]): string {
  const sorted = recipients
    .map((e) => normalizeEmailAddress(e))
    .filter(Boolean)
    .sort();
  return sorted.join(",");
}

async function fetchFirstAttachment(params: {
  apiKey: string;
  inboxId: string;
  messageId: string;
  attachment: AgentMailWebhookAttachment;
  mediaMaxMb: number;
}): Promise<{ path: string; contentType: string } | null> {
  const client = getAgentMailClient(params.apiKey);
  const result = await client.inboxes.messages.getAttachment(
    params.inboxId,
    params.messageId,
    params.attachment.attachment_id
  );
  let buffer: Buffer | null = null;
  let contentType = params.attachment.content_type ?? undefined;
  if (Buffer.isBuffer(result)) {
    buffer = result;
  } else if (typeof result === "string") {
    buffer = Buffer.from(result, "base64");
  } else if (result && typeof result === "object") {
    const record = result as unknown as Record<string, unknown>;
    const content = record.content ?? record.data ?? record.body;
    if (Buffer.isBuffer(content)) {
      buffer = content;
    } else if (typeof content === "string") {
      buffer = Buffer.from(content, "base64");
    }
    if (!contentType && typeof record.contentType === "string") {
      contentType = record.contentType;
    }
  }
  if (!buffer) {
    return null;
  }
  const maxBytes = params.mediaMaxMb * 1024 * 1024;
  if (buffer.length > maxBytes) {
    throw new Error("Attachment exceeds configured mediaMaxMb");
  }
  const core = getAgentMailRuntime();
  const saved = await core.channel.media.saveMediaBuffer(
    buffer,
    contentType ?? "application/octet-stream",
    "inbound",
    maxBytes
  );
  return saved;
}

async function deliverAgentMailReply(params: {
  apiKey: string;
  inboxId: string;
  replyToId: string;
  recipients: string[]; // Explicit list of who to send to
  text: string;
  mediaUrls?: string[];
  mediaMaxMb: number;
}): Promise<void> {
  const client = getAgentMailClient(params.apiKey);
  const core = getAgentMailRuntime();
  core.logging
    .getChildLogger({ channel: "agentmail" })
    .debug(
      `[agentmail] outbound reply to ${
        params.recipients.length
      } recipient(s): ${params.recipients.join(", ")}`
    );
  const safeText = normalizeOutboundText(params.text);
  const html = buildHtmlFromText(safeText);
  const attachments: Array<{
    content: string;
    filename: string;
    contentType?: string;
  }> = [];
  for (const url of params.mediaUrls ?? []) {
    const fetched = await core.channel.media.fetchRemoteMedia({ url });
    const maxBytes = params.mediaMaxMb * 1024 * 1024;
    if (fetched.buffer.length > maxBytes) {
      throw new Error(`Attachment exceeds ${params.mediaMaxMb} MB limit`);
    }
    attachments.push({
      content: fetched.buffer.toString("base64"),
      filename: guessFilenameFromUrl(url, fetched.contentType),
      contentType: fetched.contentType,
    });
  }

  // Explicitly pass recipients (supports both single and multiple)
  const replyPayload = {
    to:
      params.recipients.length === 1 ? params.recipients[0] : params.recipients,
    text: safeText,
    html,
    attachments: attachments.length > 0 ? attachments : undefined,
  };

  await client.inboxes.messages.reply(
    params.inboxId,
    params.replyToId,
    replyPayload as any
  );
}

// Handles incoming webhook event: validates, authorizes, fetches attachments, routes to agent
async function handleInboundEvent(params: {
  event: AgentMailWebhookEvent;
  target: WebhookTarget;
}): Promise<void> {
  const core = getAgentMailRuntime();
  const cfg = await core.config.loadConfig();

  // 1. Resolve account and validate configuration
  const account = resolveAgentMailAccount({
    cfg,
    accountId: params.target.accountId,
  });
  if (!account.enabled) {
    return;
  }
  const apiKey = account.apiKey;
  const inboxId = account.inboxId;
  if (!apiKey || !inboxId) {
    throw new Error("AgentMail apiKey and inboxId are required");
  }
  const message = params.event.message;
  if (!message?.message_id) {
    return;
  }
  const messageId = message.message_id;
  if (message.inbox_id && inboxId && message.inbox_id !== inboxId) {
    return;
  }

  // 2. Extract sender info and message body
  const sender = resolveSender(message);
  const senderEmail = normalizeEmailAddress(sender?.email);
  if (!senderEmail) {
    return;
  }
  const senderName = sender?.name?.trim() || undefined;
  const rawBody =
    message.extracted_text?.trim() ||
    message.text?.trim() ||
    stripHtmlToText(message.extracted_html ?? message.html) ||
    "";
  if (!rawBody) {
    return;
  }

  // 2b. Detect group emails (multiple recipients beyond our inbox)
  const toRecipients = extractRecipients(message.to);
  const ccRecipients = extractRecipients(message.cc);
  const allRecipients = [...toRecipients, ...ccRecipients];
  const normalizedInboxId = normalizeEmailAddress(inboxId);
  const otherRecipients = allRecipients.filter(
    (email) => normalizeEmailAddress(email) !== normalizedInboxId
  );
  const isGroupEmail = otherRecipients.length > 0;
  const groupId =
    message.thread_id || generateGroupIdFromRecipients(allRecipients);

  // DEBUG: Log webhook data with group detection
  try {
    const fs = await import("node:fs/promises");
    const debugPath = `${process.env.HOME}/.openclaw/agentmail-webhook-debug.jsonl`;
    const debugEntry =
      JSON.stringify({
        timestamp: new Date().toISOString(),
        message_id: message.message_id,
        thread_id: message.thread_id,
        from: message.from,
        to: message.to,
        cc: message.cc,
        subject: message.subject,
        inbox_id: message.inbox_id,
        detected_isGroup: isGroupEmail,
        detected_otherRecipients: otherRecipients,
        detected_groupId: isGroupEmail ? groupId : null,
      }) + "\n";
    await fs.appendFile(debugPath, debugEntry).catch(() => {});
  } catch {}

  // 3. Compute authorization (dmPolicy + allowFrom + command authorization)
  const dmPolicy = account.config.dmPolicy ?? "pairing";
  const configuredAllowFrom = (account.config.allowFrom ?? []).map((entry) =>
    String(entry)
  );
  const shouldComputeAuth =
    core.channel.commands.shouldComputeCommandAuthorized(rawBody, cfg);
  const storeAllowFrom =
    dmPolicy !== "open" || shouldComputeAuth
      ? await core.channel.pairing
          .readAllowFromStore("agentmail")
          .catch(() => [])
      : [];
  const effectiveAllowFrom = [...configuredAllowFrom, ...storeAllowFrom];
  const useAccessGroups = cfg.commands?.useAccessGroups !== false;
  const senderAllowedForCommands = isSenderAllowed(
    senderEmail,
    effectiveAllowFrom
  );
  const commandAuthorized = shouldComputeAuth
    ? core.channel.commands.resolveCommandAuthorizedFromAuthorizers({
        useAccessGroups,
        authorizers: [
          {
            configured: effectiveAllowFrom.length > 0,
            allowed: senderAllowedForCommands,
          },
        ],
      })
    : undefined;

  // 4. Enforce dmPolicy (disabled, pairing, allowlist, open)
  if (dmPolicy === "disabled") {
    return;
  }
  if (dmPolicy !== "open" && !senderAllowedForCommands) {
    if (dmPolicy === "pairing") {
      const { code, created } = await core.channel.pairing.upsertPairingRequest(
        {
          channel: "agentmail",
          id: senderEmail,
          meta: { name: senderName },
        }
      );
      if (created) {
        const replyText = core.channel.pairing.buildPairingReply({
          channel: "agentmail",
          idLine: `Your email: ${senderEmail}`,
          code,
        });
        const client = getAgentMailClient(apiKey);
        await client.inboxes.messages.send(inboxId, {
          to: senderEmail,
          subject: "OpenClaw pairing request",
          text: replyText,
          html: buildHtmlFromText(replyText),
        });
      }
    }
    return;
  }

  // 5. Fetch first attachment if present
  let mediaPath: string | undefined;
  let mediaType: string | undefined;
  const attachment = message.attachments?.[0];
  if (attachment) {
    try {
      const mediaMaxMb = account.mediaMaxMb ?? DEFAULT_MEDIA_MAX_MB;
      const saved = await fetchFirstAttachment({
        apiKey,
        inboxId,
        messageId,
        attachment,
        mediaMaxMb,
      });
      mediaPath = saved?.path;
      mediaType = saved?.contentType;
    } catch (err) {
      core.logging
        .getChildLogger()
        .warn(`[agentmail] attachment fetch failed: ${String(err)}`);
    }
  }

  // 6. Resolve routing and build inbound context
  const route = core.channel.routing.resolveAgentRoute({
    cfg,
    channel: "agentmail",
    accountId: account.accountId,
    peer: isGroupEmail
      ? { kind: "group", id: groupId }
      : { kind: "dm", id: senderEmail },
  });

  const storePath = core.channel.session.resolveStorePath(cfg.session?.store, {
    agentId: route.agentId,
  });
  const envelopeOptions = core.channel.reply.resolveEnvelopeFormatOptions(cfg);
  const previousTimestamp = core.channel.session.readSessionUpdatedAt({
    storePath,
    sessionKey: route.sessionKey,
  });
  const fromLabel = senderName || senderEmail;
  const body = core.channel.reply.formatAgentEnvelope({
    channel: "Email",
    from: fromLabel,
    timestamp: message.created_at ? Date.parse(message.created_at) : undefined,
    previousTimestamp,
    envelope: envelopeOptions,
    body: rawBody,
  });
  const ctxPayload = core.channel.reply.finalizeInboundContext({
    Body: body,
    RawBody: rawBody,
    CommandBody: rawBody,
    From: isGroupEmail
      ? `agentmail:group:${groupId}`
      : `agentmail:${senderEmail}`,
    To: isGroupEmail ? `channel:${groupId}` : `agentmail:${inboxId}`,
    SessionKey: route.sessionKey,
    AccountId: route.accountId,
    ChatType: isGroupEmail ? "group" : "direct",
    ConversationLabel: isGroupEmail
      ? `Group (${otherRecipients.length + 1} participants)`
      : fromLabel,
    SenderName: senderName,
    SenderId: senderEmail,
    CommandAuthorized: commandAuthorized,
    Provider: "agentmail",
    Surface: "agentmail",
    MessageSid: message.message_id,
    MediaPath: mediaPath,
    MediaType: mediaType,
    MediaUrl: mediaPath,
    OriginatingChannel: "agentmail",
    OriginatingTo: isGroupEmail
      ? `channel:${groupId}`
      : `agentmail:${senderEmail}`,
  });

  // 7. Record session and route
  await core.channel.session.recordInboundSession({
    storePath,
    sessionKey: route.sessionKey,
    ctx: ctxPayload,
    updateLastRoute: {
      sessionKey: route.sessionKey,
      channel: "agentmail",
      to: isGroupEmail ? groupId : senderEmail,
      accountId: route.accountId,
      threadId: message.thread_id ?? null,
    },
    onRecordError: (err) => {
      core.logging
        .getChildLogger()
        .warn(`[agentmail] failed updating session meta: ${String(err)}`);
    },
  });

  // 8. Dispatch to agent and send reply
  const tableMode = core.channel.text.resolveMarkdownTableMode({
    cfg,
    channel: "agentmail",
    accountId: account.accountId,
  });

  await core.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
    ctx: ctxPayload,
    cfg,
    dispatcherOptions: {
      deliver: async (payload) => {
        const rawText = normalizeOutboundText(payload.text);
        const text = core.channel.text.convertMarkdownTables(
          rawText,
          tableMode
        );
        const mediaUrls = payload.mediaUrls?.length
          ? payload.mediaUrls
          : payload.mediaUrl
          ? [payload.mediaUrl]
          : [];
        await deliverAgentMailReply({
          apiKey,
          inboxId,
          replyToId: messageId,
          recipients: isGroupEmail
            ? [senderEmail, ...otherRecipients]
            : [senderEmail],
          text,
          mediaUrls,
          mediaMaxMb: account.mediaMaxMb ?? DEFAULT_MEDIA_MAX_MB,
        });
      },
      onError: (err, info) => {
        core.logging
          .getChildLogger()
          .warn(`[agentmail] ${info.kind} reply failed: ${String(err)}`);
      },
    },
  });
}

export async function handleAgentMailWebhookRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  const logger = getAgentMailRuntime().logging.getChildLogger({
    channel: "agentmail",
  });
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = normalizeWebhookPath(url.pathname);
  const targets = webhookTargets.get(path);
  if (!targets || targets.length === 0) {
    return false;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Allow", "POST");
    res.end("Method Not Allowed");
    return true;
  }

  const rawBody = await readRawBody(req, MAX_WEBHOOK_BYTES);
  if (!rawBody.ok || !rawBody.value) {
    res.statusCode = rawBody.error === "payload too large" ? 413 : 400;
    res.end(rawBody.error ?? "invalid payload");
    return true;
  }

  const signature = String(req.headers["x-agentmail-signature"] ?? "");
  const svixSignature = String(
    req.headers["svix-signature"] ?? req.headers["webhook-signature"] ?? ""
  );
  const svixId = String(
    req.headers["svix-id"] ?? req.headers["webhook-id"] ?? ""
  );
  const svixTimestamp = String(
    req.headers["svix-timestamp"] ?? req.headers["webhook-timestamp"] ?? ""
  );
  let matched: WebhookTarget | undefined;
  if (signature) {
    matched = targets.find((entry) =>
      verifySignature(rawBody.value as Buffer, signature, entry.secret)
    );
  } else if (svixSignature) {
    matched = targets.find((entry) =>
      verifySvixSignature({
        payload: rawBody.value as Buffer,
        signatureHeader: svixSignature,
        msgId: svixId,
        timestamp: svixTimestamp,
        secret: entry.secret,
      })
    );
  }
  if (!matched) {
    const digest = crypto
      .createHmac("sha256", targets[0]?.secret ?? "")
      .update(rawBody.value)
      .digest();
    const expectedHex = digest.toString("hex");
    const expectedBase64 = digest.toString("base64");
    const headerKeys = Object.keys(req.headers || {}).toSorted();
    const signatureHeaderCandidates = headerKeys
      .filter((key) => key.toLowerCase().includes("signature"))
      .map((key) => `${key}:${String(req.headers[key] ?? "").slice(0, 16)}`);
    logger.warn(
      `[agentmail] webhook unauthorized: signatureLen=${signature.length} ` +
        `sigPrefix=${signature.slice(
          0,
          12
        )} expectedHexPrefix=${expectedHex.slice(0, 12)} ` +
        `expectedB64Prefix=${expectedBase64.slice(0, 12)} bodyBytes=${
          rawBody.value.length
        } ` +
        `headerKeys=${headerKeys.join(
          ","
        )} signatureHeaders=${signatureHeaderCandidates.join(",")}`
    );
  }
  const target = matched;
  if (!target) {
    res.statusCode = 401;
    res.end("unauthorized");
    return true;
  }

  const event = parseWebhookEvent(rawBody.value as Buffer);
  if (!event) {
    res.statusCode = 400;
    res.end("invalid payload");
    return true;
  }

  if (event.event_type !== "message.received") {
    res.statusCode = 200;
    res.end("ok");
    return true;
  }

  handleInboundEvent({ event, target }).catch((err) => {
    getAgentMailRuntime()
      .logging.getChildLogger()
      .warn(`[agentmail] webhook processing failed: ${String(err)}`);
  });

  res.statusCode = 200;
  res.end("ok");
  return true;
}
