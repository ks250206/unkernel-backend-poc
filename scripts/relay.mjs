import http from 'node:http';
import { server as wisp } from '@mercuryworkshop/wisp-js/server';

const origins = new Set(['https://ks250206.github.io', 'http://localhost:3000', 'http://127.0.0.1:3000']);
if (process.env.KODAMA_ORIGIN) origins.add(new URL(process.env.KODAMA_ORIGIN).origin);
Object.assign(wisp.options, {
  hostname_whitelist: [/^(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com|anthropic\.com|claude\.ai|claude\.com)$/],
  port_whitelist: [443], allow_udp_streams: false, allow_direct_ip: false,
  allow_private_ips: false, allow_loopback_ips: false, dns_result_order: 'ipv4first',
});
const server = http.createServer((req, res) => res.writeHead(404).end());
server.on('upgrade', (req, socket, head) => {
  if (!origins.has(req.headers.origin) || req.url !== '/wisp/') {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  wisp.routeRequest(req, socket, head);
});
server.listen(5001, '127.0.0.1', () => console.log('Kodama Wisp: ws://127.0.0.1:5001/wisp/'));
