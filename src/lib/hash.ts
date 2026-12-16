/**
 * Deterministic 64-bit FNV-1a hash rendered as 16 lowercase hex characters.
 * Small, synchronous and dependency-free so WL fingerprints are reproducible
 * across browsers and across runs.
 */
export function hashString(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}
