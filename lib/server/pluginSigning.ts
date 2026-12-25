import crypto from 'crypto';
import { EXAMPLE_PLUGINS, buildExamplePluginZip } from '../examplePlugins';
import {
  PLUGIN_REGISTRY_SCHEMA,
  type PluginRegistryEntry,
  type PluginRegistryFeed,
} from '../pluginRegistry';

// Standard ASN.1 DER prefixes for raw 32-byte Ed25519 keys (RFC 8410)
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export interface GeneratedEd25519Keypair {
  publicKeyBase64: string;
  publicKeyHex: string;
  privateKeyBase64: string;
  fingerprint: string;
}

export function decodeBinaryKeyOrSignature(raw: string, expectedBytes: 32 | 64): Buffer {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Ed25519 key or signature cannot be empty.');
  }
  if (trimmed.length === expectedBytes * 2 && /^[a-fA-F0-9]+$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const decoded = Buffer.from(padded, 'base64');
  if (decoded.byteLength !== expectedBytes) {
    throw new Error(`Expected ${expectedBytes} raw bytes, got ${decoded.byteLength}.`);
  }
  return decoded;
}

/**
 * Generates an Ed25519 keypair whose raw 32-byte public key is wire-compatible
 * with PHP ext-sodium (sodium_crypto_sign_verify_detached) and php-src/bin/plugin_sign.php.
 */
export function generateEd25519Keypair(): GeneratedEd25519Keypair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer;

  const rawPub = spkiDer.subarray(spkiDer.byteLength - 32);
  const rawPriv = pkcs8Der.subarray(pkcs8Der.byteLength - 32);
  const fingerprint = crypto.createHash('sha256').update(rawPub).digest('hex').slice(0, 16);

  return {
    publicKeyBase64: rawPub.toString('base64'),
    publicKeyHex: rawPub.toString('hex'),
    privateKeyBase64: rawPriv.toString('base64'),
    fingerprint,
  };
}

/**
 * Produces a 64-byte detached Ed25519 signature over raw archive bytes,
 * returning standard base64 matching `php bin/plugin_sign.php sign`.
 */
export function signBufferEd25519(payload: Buffer, privateKeyRawEncoded: string): string {
  const rawPriv = decodeBinaryKeyOrSignature(privateKeyRawEncoded, 32);
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, rawPriv]);
  const keyObj = crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
  const sig = crypto.sign(null, payload, keyObj);
  return sig.toString('base64');
}

/**
 * Verifies a detached 64-byte Ed25519 signature against raw archive bytes and a 32-byte public key.
 */
export function verifyBufferEd25519(
  payload: Buffer,
  signatureEncoded: string,
  publicKeyRawEncoded: string
): boolean {
  try {
    const rawPub = decodeBinaryKeyOrSignature(publicKeyRawEncoded, 32);
    const rawSig = decodeBinaryKeyOrSignature(signatureEncoded, 64);
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    return crypto.verify(null, payload, keyObj, rawSig);
  } catch {
    return false;
  }
}

let cachedRegistryFeed: PluginRegistryFeed | null = null;

/**
 * Builds the live built-in `papihost.plugin_registry/v1` JSON catalog
 * from the 4 bundled example PHP plugins with real computed SHA-256 digests.
 */
export async function buildDefaultRegistryFeed(): Promise<PluginRegistryFeed> {
  if (cachedRegistryFeed) {
    return cachedRegistryFeed;
  }

  const plugins: PluginRegistryEntry[] = [];
  for (const example of EXAMPLE_PLUGINS) {
    const zipBuf = await buildExamplePluginZip(example.id);
    const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');

    plugins.push({
      slug: example.slug,
      name: example.name,
      version: example.version,
      description: example.manifest.description,
      author: example.manifest.author || 'PapiHost Core',
      category: example.category,
      license: example.manifest.license || 'MIT',
      min_php: example.manifest.min_php || '8.1',
      download_url: `/api/plugins/examples/${example.id}/zip`,
      sha256,
      capabilities: example.manifest.capabilities || [],
      hooks: example.manifest.hooks || [],
      mcp_tools: (example.manifest.mcp_tools || []).map((t) => t.name),
      highlights: example.highlights,
      test_scenario: example.testScenario,
      released_at: '2026-01-15T00:00:00Z',
    });
  }

  cachedRegistryFeed = {
    schema: PLUGIN_REGISTRY_SCHEMA,
    name: 'PapiHost Official Starter Registry',
    description:
      'Built-in curated static JSON plugin catalog (papihost.plugin_registry/v1) with real SHA-256 archive digests for one-click install and update checks.',
    generated_at: new Date().toISOString(),
    plugins,
  };

  return cachedRegistryFeed;
}
