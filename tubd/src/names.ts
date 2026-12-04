// Instance names: what an owner types becomes a DNS label (spaces become
// dashes), and an instance not named yet gets a friendly suggestion,
// <adjective>-tubs. Whether a name may be used on tubs.dev is shebang
// services' call (it keeps the reserved and offensive lists); tubd only asks.
import { randomInt } from 'node:crypto';

export const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const ADJECTIVES = [
  'amber', 'azure', 'balmy', 'bouncy', 'brave', 'breezy', 'bright', 'brisk', 'bubbly', 'calm',
  'candid', 'cheery', 'chill', 'clever', 'cobalt', 'comfy', 'cosmic', 'cozy', 'crisp', 'curious',
  'dapper', 'dazzling', 'dewy', 'dreamy', 'eager', 'easy', 'electric', 'fancy', 'fizzy', 'fluffy',
  'foamy', 'fresh', 'friendly', 'frosty', 'gentle', 'giddy', 'glassy', 'gleaming', 'glowing', 'golden',
  'groovy', 'happy', 'hazel', 'hearty', 'honest', 'humble', 'icy', 'jolly', 'jovial', 'keen',
  'kind', 'lively', 'lucky', 'lunar', 'mellow', 'merry', 'minty', 'misty', 'modest', 'mossy',
  'nifty', 'nimble', 'noble', 'peachy', 'peppy', 'perky', 'plucky', 'polished', 'quick', 'quiet',
  'radiant', 'rapid', 'rosy', 'rustic', 'salty', 'serene', 'shiny', 'silky', 'silver', 'sleek',
  'snappy', 'snug', 'soapy', 'solar', 'sparkly', 'spry', 'steady', 'steamy', 'sturdy', 'sunny',
  'swift', 'tidal', 'tidy', 'toasty', 'tranquil', 'trusty', 'velvet', 'vivid', 'warm', 'witty',
  'zesty', 'zippy',
];

/** A suggestion for an instance with no name yet: an adjective and "tubs", such as sunny-tubs. */
export function suggestName(pick: (n: number) => number = randomInt): string {
  return `${ADJECTIVES[pick(ADJECTIVES.length)]}-tubs`;
}

/** What someone typed, as a DNS label: lowercase, spaces and underscores to dashes, nothing else kept. */
export function normalName(typed: string): string {
  return typed
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}
