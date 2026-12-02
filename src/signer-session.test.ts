import { describe, expect, it } from "vitest";
import {
  generateSecretKey,
  getPublicKey,
  nip19,
  verifyEvent,
} from "nostr-tools";
import { importSigner } from "./signer-session";

describe("memory-only imported signer", () => {
  it("signs multiple independent event and media templates until destroyed", async () => {
    const secret = generateSecretKey();
    const session = importSigner(nip19.nsecEncode(secret));
    expect(session.pubkey).toBe(getPublicKey(secret));
    for (const kind of [30402, 0, 10002, 24242, 5]) {
      const template = {
        kind,
        created_at: 1700000000,
        tags: [["t", "test"]],
        content: "public content",
      };
      const signed = await session.sign(template);
      expect(signed.pubkey).toBe(session.pubkey);
      expect(verifyEvent(signed)).toBe(true);
      signed.tags[0][1] = "changed";
      expect(template.tags[0][1]).toBe("test");
    }
    session.destroy();
    session.destroy();
    await expect(
      session.sign({ kind: 0, created_at: 1, tags: [], content: "" }),
    ).rejects.toThrow("session has ended");
  });

  it("rejects public keys, raw secrets, malformed and invalid scalar keys without echoing input", () => {
    const secret = generateSecretKey();
    for (const value of [
      nip19.npubEncode(getPublicKey(secret)),
      "invalid-sensitive-value",
      "ab".repeat(32),
      nip19.nsecEncode(new Uint8Array(32)),
    ]) {
      expect(() => importSigner(value)).toThrow(
        /Enter a(n nsec private key| valid nsec private key)/,
      );
      try {
        importSigner(value);
      } catch (error) {
        expect(String(error)).not.toContain(value);
      }
    }
  });
});
