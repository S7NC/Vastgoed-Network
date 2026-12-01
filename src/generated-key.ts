import {
  finalizeEvent,
  getPublicKey,
  nip19,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import { privateKeyFromSeedWords } from "nostr-tools/nip06";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

export interface GeneratedKey {
  pubkey: string;
  sign(template: EventTemplate): Promise<Event>;
  backup(): string;
  destroy(): void;
}

export function generateBrowserKey(): GeneratedKey {
  let mnemonic = generateMnemonic(wordlist, 256);
  const secret = privateKeyFromSeedWords(mnemonic, "", 0);
  const pubkey = getPublicKey(secret);
  let destroyed = false;

  function assertActive(): void {
    if (destroyed) throw new Error("Generated key has been destroyed.");
  }

  return {
    pubkey,
    async sign(template) {
      assertActive();
      return finalizeEvent(
        {
          kind: template.kind,
          created_at: template.created_at,
          content: template.content,
          tags: template.tags.map((tag) => [...tag]),
        },
        secret,
      );
    },
    backup() {
      assertActive();
      return [
        "Vastgoed.net Nostr Key Backup",
        "",
        `Recovery words (BIP39, English, 24 words): ${mnemonic}`,
        "Derivation: Nostr NIP-06 (BIP32/BIP44)",
        "Derivation path: m/44'/1237'/0'/0/0 (account 0)",
        "BIP39 passphrase: empty string (no passphrase)",
        "",
        `Public key (npub): ${nip19.npubEncode(pubkey)}`,
        `Private key (nsec): ${nip19.nsecEncode(secret)}`,
        "",
        "WARNING: This plaintext document contains your private key.",
        "The recovery words also grant full control of this identity. Never share them.",
        "Recover with a BIP39/NIP-06 compatible signer using the path and empty passphrase above, or import the nsec above.",
        "Import this private key into a trusted Nostr signer to manage future listings.",
        "Keep this backup private and offline. Anyone with this key can act as you.",
        "There is no membership account recovery for this key. Losing it means losing control of your listings.",
        "",
      ].join("\n");
    },
    destroy() {
      secret.fill(0);
      // JavaScript strings cannot be wiped; release our reference to the words.
      mnemonic = "";
      destroyed = true;
    },
  };
}
