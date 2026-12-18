import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

const privateOverride = () => ['1', 'true', 'yes'].includes(String(process.env.ALLOW_PRIVATE_TARGETS || '').toLowerCase());

export function isPrivateAddress(address) {
  let parsed;
  try { parsed = ipaddr.parse(address); } catch { return true; }
  if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) {
    return isPrivateAddress(parsed.toIPv4Address().toString());
  }
  // ipaddr.js classifies loopback, private, link-local, unique-local,
  // carrier-grade NAT, multicast, reserved, and other special ranges.
  if (parsed.range() !== 'unicast') return true;
  // Benchmarking networks are not public media hosts either.
  if (parsed.kind() === 'ipv4') {
    const [a, b] = parsed.toByteArray();
    if (a === 198 && (b === 18 || b === 19)) return true;
  }
  return false;
}

export class TargetError extends Error {
  constructor(message, status = 403) {
    super(message);
    this.status = status;
  }
}

export async function assertTargetAllowed(value) {
  let target;
  try { target = value instanceof URL ? value : new URL(value); } catch {
    throw new TargetError('URL target tidak valid.', 400);
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new TargetError('Hanya target HTTP/HTTPS yang diizinkan.', 400);
  }
  if (target.username || target.password) {
    throw new TargetError('Target dengan kredensial tidak diizinkan.', 400);
  }
  if (privateOverride()) return target;

  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new TargetError('Hostname target tidak dapat diresolve.', 502);
  }
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new TargetError('Target privat/loopback tidak diizinkan. Atur ALLOW_PRIVATE_TARGETS=1 hanya untuk testing lokal.', 403);
  }
  return target;
}
