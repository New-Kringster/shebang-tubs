import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { privateConnectHost } from '../src/connect-host.ts';

const serve = { host: 'device.private.ts.net:7071', proxy: '172.30.0.1' };
const headers = {
  host: serve.host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.80.1.31',
  'x-forwarded-host': serve.host, 'tailscale-user-login': 'test@example.test',
};
function req(h: Record<string, string>, remoteAddress = serve.proxy) {
  return { headers: h, socket: { remoteAddress } } as IncomingMessage;
}

test('private Connect still accepts only plain loopback by default', () => {
  assert(privateConnectHost(req({ host: 'localhost:7071' })));
  assert(privateConnectHost(req({ host: '[::1]' })));
  assert(!privateConnectHost(req({ host: '127.0.0.1', forwarded: 'for=1' })));
  assert(!privateConnectHost(req(headers)));
  assert(!privateConnectHost(req({host: 'other.site.test'}), serve));
});

test('the configured Serve path requires its exact host, gateway, HTTPS and tailnet user', () => {
  assert(privateConnectHost(req(headers), serve));
  assert(privateConnectHost(req({ ...headers, 'x-forwarded-for': 'fd7a:115c:a1e0::5' }, '::ffff:172.30.0.1'), serve));
  assert(!privateConnectHost(req(headers, '172.30.0.3'), serve));
  for (const change of [
    ['host', 'device.private.ts.net:7070'], ['host','public.tubs.dev'], ['tailscale-user-login',''],
    ['x-forwarded-for','100.128.1.2'], ['x-forwarded-for','100.64.1.1, 198.51.100.4'],
    ['x-forwarded-proto','http'], ['x-forwarded-host','someone.else.ts.net'],
    ['cf-connecting-ip','100.64.1.3'],['x-real-ip','100.64.1.3'],['forwarded','for=1'],
  ]) assert(!privateConnectHost(req({ ...headers, [change[0]!]: change[1]! }), serve));
});

