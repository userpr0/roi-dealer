import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/*
 * Google's keys of mailboxes at rest (ADR-0031): AES-256-GCM, with a key made from the secret of our
 * application at Google, which lives only in the variables of the worker. A stored key is of no use
 * without it, belongs to its own mailbox only, and stops working when the secret is changed: then
 * every mailbox is connected again.
 */

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface KeyBox {
  seal(mailboxId: string, key: string): Uint8Array;
  /** `undefined` when the key was sealed with another secret or for another mailbox. */
  open(mailboxId: string, sealed: Uint8Array): string | undefined;
}

export function createKeyBox(secret: string): KeyBox {
  const cipherKey = Buffer.from(
    hkdfSync('sha256', secret, 'roi-dealer', 'mailbox keys, version 1', 32),
  );
  return {
    seal(mailboxId, key) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', cipherKey, nonce);
      cipher.setAAD(Buffer.from(mailboxId));
      const words = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), words]);
    },
    open(mailboxId, sealed) {
      const bytes = Buffer.from(sealed);
      if (bytes.length <= NONCE_BYTES + TAG_BYTES) return undefined;
      try {
        const decipher = createDecipheriv('aes-256-gcm', cipherKey, bytes.subarray(0, NONCE_BYTES));
        decipher.setAAD(Buffer.from(mailboxId));
        decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
        return Buffer.concat([
          decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        return undefined;
      }
    },
  };
}
