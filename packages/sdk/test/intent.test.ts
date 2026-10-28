import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import vectors from '../test-vectors/intent-hash.json';
import {
  intentFromJson,
  intentHash,
  intentToJson,
  signIntent,
  verifyIntentSignature,
  type IntentJson,
} from '../src';

const sample = (vectors as { intent: IntentJson }[])[0].intent;

describe('intent hash', () => {
  // The vault test `intent_hash_matches_shared_vector` checks the same file, so a pass on
  // both sides proves the TS and Rust encodings agree byte for byte.
  for (const v of vectors as { name: string; intent: IntentJson; hash: string }[]) {
    it(`matches shared vector "${v.name}"`, () => {
      expect(intentHash(intentFromJson(v.intent)).toString('hex')).toBe(v.hash);
    });
  }

  it('changes when any field changes', () => {
    const base = intentHash(intentFromJson(sample)).toString('hex');
    const variants: Partial<IntentJson>[] = [
      { amount: '1000000010' },
      { fee: '0' },
      { expiry: '1767225601' },
      { nonce: '2' },
      { dest_chain: 'base' },
      { dest_wallet: '08'.repeat(32) },
      { client: Keypair.random().publicKey() },
    ];
    for (const patch of variants) {
      expect(intentHash(intentFromJson({ ...sample, ...patch })).toString('hex')).not.toBe(base);
    }
  });

  it('round-trips through JSON', () => {
    expect(intentToJson(intentFromJson(sample))).toEqual(sample);
  });

  it('rejects malformed JSON fields', () => {
    expect(() => intentFromJson({ ...sample, amount: '-10' })).toThrow();
    expect(() => intentFromJson({ ...sample, amount: '1.5' })).toThrow();
    expect(() => intentFromJson({ ...sample, dest_wallet: 'zz' })).toThrow();
  });
});

describe('intent signature', () => {
  const signer = Keypair.random();
  const intent = intentFromJson({ ...sample, client: signer.publicKey() });

  it('verifies with the signing key', () => {
    const signed = signIntent(intent, signer);
    expect(
      verifyIntentSignature(
        Buffer.from(signed.intent_hash, 'hex'),
        Buffer.from(signed.signature, 'hex'),
        signer.rawPublicKey(),
      ),
    ).toBe(true);
  });

  it('fails with another key or a different hash', () => {
    const signed = signIntent(intent, signer);
    const sig = Buffer.from(signed.signature, 'hex');
    expect(
      verifyIntentSignature(Buffer.from(signed.intent_hash, 'hex'), sig, Keypair.random().rawPublicKey()),
    ).toBe(false);
    const other = intentHash({ ...intent, nonce: intent.nonce + 1n });
    expect(verifyIntentSignature(other, sig, signer.rawPublicKey())).toBe(false);
  });

  it('refuses to sign an amount that is not a multiple of 10', () => {
    expect(() => signIntent({ ...intent, amount: 1005n }, signer)).toThrow(/multiple of 10/);
  });
});
