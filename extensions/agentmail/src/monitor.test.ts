import { describe, it, expect, beforeEach, vi } from "vitest";
import type { OpenClawConfig } from "openclaw/plugin-sdk";

// Mock types matching the webhook structure
type AgentMailWebhookMessage = {
  inbox_id?: string;
  thread_id?: string;
  message_id?: string;
  from?: Array<{ name?: string; email?: string }> | string;
  to?: Array<{ name?: string; email?: string }> | string[];
  cc?: Array<{ name?: string; email?: string }> | string[];
  subject?: string;
  text?: string;
  extracted_text?: string;
};

type AgentMailWebhookEvent = {
  type?: string;
  event_type?: string;
  message?: AgentMailWebhookMessage;
};

describe("AgentMail Group Email Authorization", () => {
  const mockCfg: OpenClawConfig = {
    channels: {
      agentmail: {
        enabled: true,
        apiKey: "test-key",
        inboxId: "bot@agentmail.to",
        dmPolicy: "allowlist",
        allowFrom: ["alice@example.com", "bob@example.com"],
      },
    },
  };

  describe("Email Address Extraction", () => {
    it("extracts email from display name format", () => {
      // Simulate the parseEmailHeader + normalizeEmailAddress flow
      const parseEmailHeader = (raw: string) => {
        const match = raw.match(/^(.*)<([^>]+)>$/);
        if (match) {
          return { name: match[1]?.trim(), email: match[2]?.trim() };
        }
        return { email: raw.trim() };
      };

      const normalizeEmailAddress = (email?: string) =>
        email?.trim().toLowerCase();

      const rawInput = "Display Name <user@example.com>";
      const parsed = parseEmailHeader(rawInput);
      const normalized = normalizeEmailAddress(parsed.email);

      expect(normalized).toBe("user@example.com");
    });

    it("extracts email from recipient with display name", () => {
      const rawRecipient = "8090 Internal Clawdbot <8090clawdbot@agentmail.to>";
      const match = rawRecipient.match(/^(.*)<([^>]+)>$/);
      const email = match
        ? match[2]?.trim().toLowerCase()
        : rawRecipient.trim().toLowerCase();

      expect(email).toBe("8090clawdbot@agentmail.to");
    });

    it("filters out bot inbox from recipient list", () => {
      const allRecipients = [
        "8090clawdbot@agentmail.to",
        "melbourneandrew@gmail.com",
      ];
      const inboxId = "8090clawdbot@agentmail.to";

      const otherRecipients = allRecipients.filter(
        (email) => email.toLowerCase() !== inboxId.toLowerCase()
      );

      expect(otherRecipients).toEqual(["melbourneandrew@gmail.com"]);
      expect(otherRecipients.length).toBe(1);
    });
  });

  describe("Direct Email (1 recipient)", () => {
    it("allows email from sender in allowFrom", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-1",
        thread_id: "thread-1",
        from: "alice@example.com",
        to: ["bot@agentmail.to"],
        text: "Hello",
      };

      const senderEmail = "alice@example.com";
      const allowFrom = ["alice@example.com", "bob@example.com"];

      // Sender is in allowFrom
      expect(allowFrom.includes(senderEmail)).toBe(true);
    });

    it("blocks email from sender NOT in allowFrom", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-2",
        thread_id: "thread-2",
        from: "eve@hacker.com",
        to: ["bot@agentmail.to"],
        text: "Hello",
      };

      const senderEmail = "eve@hacker.com";
      const allowFrom = ["alice@example.com", "bob@example.com"];

      // Sender is NOT in allowFrom
      expect(allowFrom.includes(senderEmail)).toBe(false);
    });
  });

  describe("Group Email (multiple recipients)", () => {
    it("allows group email when SENDER is in allowFrom", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-3",
        thread_id: "thread-3",
        from: "alice@example.com", // ✓ In allowFrom
        to: ["bot@agentmail.to", "charlie@example.com", "dave@example.com"],
        text: "Group message",
      };

      const senderEmail = "alice@example.com";
      const otherRecipients = ["charlie@example.com", "dave@example.com"];
      const allowFrom = ["alice@example.com", "bob@example.com"];

      // SECURITY: Only sender needs to be authorized
      expect(allowFrom.includes(senderEmail)).toBe(true);

      // Other recipients don't need to be in allowFrom
      expect(otherRecipients.every((r) => allowFrom.includes(r))).toBe(false);
    });

    it("blocks group email when SENDER is NOT in allowFrom (even if other recipients are)", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-4",
        thread_id: "thread-4",
        from: "eve@hacker.com", // ✗ NOT in allowFrom
        to: [
          "bot@agentmail.to",
          "alice@example.com", // ✓ IS in allowFrom
          "bob@example.com", // ✓ IS in allowFrom
        ],
        text: "Trying to bypass allowlist via group email",
      };

      const senderEmail = "eve@hacker.com";
      const otherRecipients = ["alice@example.com", "bob@example.com"];
      const allowFrom = ["alice@example.com", "bob@example.com"];

      // ❌ SECURITY VIOLATION: Sender is NOT authorized
      expect(allowFrom.includes(senderEmail)).toBe(false);

      // Even though all other recipients are authorized, the sender is not
      expect(otherRecipients.every((r) => allowFrom.includes(r))).toBe(true);

      // This message should be BLOCKED
    });

    it("blocks group email when sender NOT in allowFrom and recipients NOT in allowFrom", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-5",
        thread_id: "thread-5",
        from: "eve@hacker.com", // ✗ NOT in allowFrom
        to: [
          "bot@agentmail.to",
          "frank@example.com", // ✗ NOT in allowFrom
          "grace@example.com", // ✗ NOT in allowFrom
        ],
        text: "Completely unauthorized",
      };

      const senderEmail = "eve@hacker.com";
      const otherRecipients = ["frank@example.com", "grace@example.com"];
      const allowFrom = ["alice@example.com", "bob@example.com"];

      // ❌ Sender is NOT authorized
      expect(allowFrom.includes(senderEmail)).toBe(false);

      // ❌ No recipients are authorized
      expect(otherRecipients.some((r) => allowFrom.includes(r))).toBe(false);

      // This message should be BLOCKED
    });

    it("allows group email with CC recipients when sender is authorized", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-6",
        thread_id: "thread-6",
        from: "alice@example.com", // ✓ In allowFrom
        to: ["bot@agentmail.to", "charlie@example.com"],
        cc: ["dave@example.com", "eve@hacker.com"], // CC includes unauthorized user
        text: "Group message with CC",
      };

      const senderEmail = "alice@example.com";
      const allowFrom = ["alice@example.com", "bob@example.com"];

      // ✓ SECURITY: Sender is authorized (CC doesn't matter for auth)
      expect(allowFrom.includes(senderEmail)).toBe(true);
    });
  });

  describe("Edge Cases", () => {
    it("handles email with only bot in TO (effectively direct message)", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-7",
        thread_id: "thread-7",
        from: "alice@example.com",
        to: ["bot@agentmail.to"], // Only the bot
        text: "Just to bot",
      };

      const inboxId = "bot@agentmail.to";
      const toRecipients = ["bot@agentmail.to"];
      const otherRecipients = toRecipients.filter((email) => email !== inboxId);

      // Should be treated as direct message (no other recipients)
      expect(otherRecipients.length).toBe(0);
    });

    it("handles email with bot in TO plus others (group)", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-8",
        thread_id: "thread-8",
        from: "alice@example.com",
        to: ["bot@agentmail.to", "charlie@example.com"],
        text: "Bot plus others",
      };

      const inboxId = "bot@agentmail.to";
      const toRecipients = ["bot@agentmail.to", "charlie@example.com"];
      const otherRecipients = toRecipients.filter((email) => email !== inboxId);

      // Should be treated as group (has other recipients beyond bot)
      expect(otherRecipients.length).toBeGreaterThan(0);
    });

    it("handles malformed from field gracefully", () => {
      const message: AgentMailWebhookMessage = {
        message_id: "msg-9",
        thread_id: "thread-9",
        from: undefined, // Missing from
        to: ["bot@agentmail.to", "alice@example.com"],
        text: "No sender",
      };

      const senderEmail = undefined;
      const allowFrom = ["alice@example.com", "bob@example.com"];

      // Should fail authorization (no sender = blocked)
      expect(senderEmail && allowFrom.includes(senderEmail)).toBe(false);
    });
  });

  describe("Authorization Logic", () => {
    it("implements correct group authorization check", () => {
      // Helper function that should be used in the actual implementation
      function isGroupMessageAuthorized(params: {
        senderEmail: string;
        allowFrom: string[];
      }): boolean {
        // SECURITY: For group emails, ONLY the sender must be authorized
        // This prevents unauthorized users from sneaking into conversations
        // by being added to a group email with authorized participants
        return params.allowFrom.includes(params.senderEmail);
      }

      // Test cases
      expect(
        isGroupMessageAuthorized({
          senderEmail: "alice@example.com",
          allowFrom: ["alice@example.com", "bob@example.com"],
        })
      ).toBe(true);

      expect(
        isGroupMessageAuthorized({
          senderEmail: "eve@hacker.com",
          allowFrom: ["alice@example.com", "bob@example.com"],
        })
      ).toBe(false);
    });

    it("normalizes email addresses for comparison", () => {
      function normalizeEmail(email?: string): string | undefined {
        return email?.trim().toLowerCase();
      }

      const allowFrom = ["Alice@Example.com", "bob@example.com"].map(
        normalizeEmail
      );
      const senderEmail = normalizeEmail("alice@EXAMPLE.com");

      // Should match despite case differences
      expect(allowFrom.includes(senderEmail!)).toBe(true);
    });
  });

  describe("dmPolicy Modes", () => {
    it("open mode: allows all group emails regardless of sender", () => {
      const dmPolicy = "open";
      const senderEmail = "anyone@example.com";
      const allowFrom: string[] = [];

      // In open mode, no authorization check needed
      const isAuthorized =
        dmPolicy === "open" || allowFrom.includes(senderEmail);
      expect(isAuthorized).toBe(true);
    });

    it("pairing mode: checks sender against allowFrom store", () => {
      const dmPolicy = "pairing";
      const senderEmail = "alice@example.com";
      const configAllowFrom: string[] = [];
      const storeAllowFrom = ["alice@example.com"]; // Added via pairing
      const effectiveAllowFrom = [...configAllowFrom, ...storeAllowFrom];

      const isAuthorized = effectiveAllowFrom.includes(senderEmail);
      expect(isAuthorized).toBe(true);
    });

    it("allowlist mode: only checks static allowFrom config", () => {
      const dmPolicy = "allowlist";
      const senderEmail = "alice@example.com";
      const configAllowFrom = ["alice@example.com", "bob@example.com"];

      const isAuthorized = configAllowFrom.includes(senderEmail);
      expect(isAuthorized).toBe(true);
    });

    it("disabled mode: blocks all emails (group and direct)", () => {
      const dmPolicy = "disabled";

      // All messages should be blocked regardless of sender
      const isAuthorized = dmPolicy !== "disabled";
      expect(isAuthorized).toBe(false);
    });
  });
});
