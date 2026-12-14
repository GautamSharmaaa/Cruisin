// Governed by .rules v1.0
import { BlockList, isIP } from 'node:net';

// Published at https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6.
const cloudflareRanges = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22', '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32',
  '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'
];

const cloudflare = new BlockList();
for (const range of cloudflareRanges) {
  const [network = '', bits = ''] = range.split('/');
  cloudflare.addSubnet(network, Number(bits), network.includes(':') ? 'ipv6' : 'ipv4');
}

/**
 * The visitor's address. The hosting edge sets X-Real-IP to whoever connected to it and overwrites anything
 * a visitor sends there. When that was Cloudflare, Cloudflare's own header names the visitor. Without that
 * check, anyone reaching the server directly could claim any address.
 */
export const visitorAddress = (headers: Headers): string | undefined => {
  const peer = headers.get('x-real-ip') ?? '';
  if (!isIP(peer)) return undefined;
  const visitor = headers.get('cf-connecting-ip') ?? '';
  return isIP(visitor) && cloudflare.check(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4') ? visitor : peer;
};
