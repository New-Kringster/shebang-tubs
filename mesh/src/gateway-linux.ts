// Linux data plane, in the gateway's own network namespace. No application
// packets pass through Node. Only the per-instance WireGuard socket is public.
import { isIPv4 } from 'node:net';
import { ctPortMatches, ctReverseTcp } from './hub-render.ts';
import { transitIP, transitPort, wgPort, type Plan } from './gateway.ts';

export interface Attachment {
  dev: string;
  via: string;
  address: string;
}
export const device = 'tubwg';
export function firewall(plan: Plan, ports: Attachment[]) {
  // Validate before interpolating a remote head's data into nft or wg.
  const block = plan.block.split('/');
  const addresses = [
    plan.head.address, ...(plan.remote??[]),
    ...ports.map((p) => p.address),
    ...plan.local.flat(),
    ...plan.peers.flatMap((p) => p.addresses),
    ...plan.rules.flatMap((r) => [...r.from, ...r.to]),
  ];
  if (block.length !== 2 || !isIPv4(block[0]!) || !/^(1[2-9]|2[0-9]|3[0-2])$/.test(block[1]!) || !addresses.every((ip) => isIPv4(ip)))
    throw Error('invalid network plan');
  for (const rule of plan.rules)
    for (const spec of rule.specs)
      if (spec.proto !== 'any' && spec.proto !== 'icmp' && (!Number.isInteger(spec.from) || !Number.isInteger(spec.to)))
        throw Error('invalid rule ports');
  for (const slot of [plan.self.slot, ...plan.peers.map((p) => p.slot), ...plan.forward.flat()])
    if (!Number.isInteger(slot) || slot < 1 || slot > 16000) throw Error('invalid transit slot');
  const self = transitIP(plan.self.slot);
  const input = ['ct state invalid drop'];
  const forward: string[] = [];
  const pre: string[] = [],
    post: string[] = [],
    mark: string[] = [];
  // Relay only nested WireGuard datagrams between two authorized direct
  // neighbors. The outer source is authenticated by WireGuard AllowedIPs.
  // Recheck the pair on every packet, including existing NAT mappings.
  for (const [a, b] of plan.forward)
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      const src = transitIP(x),
        dst = transitIP(y);
      pre.push(`iifname "${device}" ip saddr ${src} ip daddr ${self} udp sport ${wgPort} udp dport ${transitPort(y)} dnat to ${dst}:${wgPort}`);
      post.push(`iifname "${device}" oifname "${device}" ip saddr ${src} ip daddr ${dst} udp dport ${wgPort} snat to ${self}:${transitPort(x)}`);
      forward.push(`iifname "${device}" oifname "${device}" ip saddr ${src} ip daddr ${dst} udp dport ${wgPort} ct status dnat accept`);
    }
  input.push(
    `iifname "${device}" ip daddr ${self} ip saddr 169.254.128.0/17 icmp type { echo-request, echo-reply } accept`,
    `iifname "${device}" ip daddr ${self} ip saddr 169.254.128.0/17 udp dport ${wgPort} accept`,
    `iifname "${device}" drop`,
  );
  for (const { dev, address } of ports) {
    input.push(`iifname "${dev}" drop`);
    forward.push(`iifname "${dev}" ip saddr != ${address} drop`, `oifname "${dev}" ip daddr != ${address} drop`);
    mark.push(`iifname "${dev}" ip saddr ${address} ip daddr ${plan.block} meta mark set 817`);
  }
  if (plan.local.length) mark.unshift('ip saddr . ip daddr { ' + plan.local.map(([a, b]) => a + ' . ' + b).join(', ') + ' } return');
  forward.push(`iifname "${device}" oifname "${device}" drop`, 'ct state invalid drop');
  if (ports.length) {
    const names = '{ ' + ports.map((p) => '"' + p.dev + '"').join(', ') + ' }';
    const all = '{ "' + device + '", ' + ports.map((p) => '"' + p.dev + '"').join(', ') + ' }';
    forward.push(
      `iifname != ${all} drop`,
      `oifname != ${all} drop`,
      `iifname "${device}" oifname ${names} ip saddr ${plan.head.address} icmp type echo-request accept`,
      `oifname "${device}" iifname ${names} ip daddr ${plan.head.address} icmp type echo-reply accept`,
    );
    for (const r of plan.rules) {
      const src = '{ ' + r.from.join(', ') + ' }',
        dst = '{ ' + r.to.join(', ') + ' }';
      for (const m of ctPortMatches(r.specs)) forward.push(`ct original ip saddr ${src} ct original ip daddr ${dst} ${m} accept`);
      const back = ctReverseTcp(r.specs);
      if (back) forward.push(`ct reply ip saddr ${src} ct reply ip daddr ${dst} ${back} tcp flags & syn == 0 accept`);
    }
  }
  const chain = (name: string, hook: string, items: string[]) => `chain ${name} {\n type ${hook};\n ${items.join('\n ')}\n}`;
  return [
    'table ip tubs_gateway {}',
    'delete table ip tubs_gateway',
    'table ip tubs_gateway {',
    chain('pick', 'filter hook prerouting priority mangle; policy accept', mark),
    chain('pre', 'nat hook prerouting priority dstnat; policy accept', pre),
    chain('post', 'nat hook postrouting priority srcnat; policy accept', post),
    chain('input', 'filter hook input priority filter; policy accept', input),
    chain('forward', 'filter hook forward priority filter; policy drop', forward),
    '}',
    '',
  ].join('\n');
}
