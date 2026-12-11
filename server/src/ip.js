// Rate-limit bucket for an IP: IPv4 as is, IPv6 by its /64 prefix (one customer usually gets a whole /64).
export function ipBucket(ip) {
  const raw = String(ip ?? '').trim().toLowerCase();
  if (!raw.includes(':')) return raw || 'unknown';
  const v4 = raw.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) return v4[1];
  const groups = expandIpv6(raw);
  return groups ? `${groups.slice(0, 4).join(':')}::/64` : raw;
}

function expandIpv6(ip) {
  const halves = ip.split('%')[0].split('::');
  if (halves.length > 2) return null;
  const part = (s) => (s ? s.split(':') : []);
  const head = part(halves[0]);
  const tail = part(halves[1]);
  const last = (halves.length === 2 ? tail : head).at(-1);
  if (last?.includes('.')) {
    const o = last.split('.').map(Number);
    if (o.length !== 4 || o.some((n) => !(n >= 0 && n <= 255))) return null;
    const hex = [((o[0] << 8) | o[1]).toString(16), ((o[2] << 8) | o[3]).toString(16)];
    (halves.length === 2 ? tail : head).splice(-1, 1, ...hex);
  }
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16).toString(16));
}

export async function hashIp(salt, ip) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}|${ipBucket(ip)}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
