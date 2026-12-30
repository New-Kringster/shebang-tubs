// The place the relay keeps for sharing with friends (src/modules/sharing/). The relay serves this account's machines and
// apps with or without it. While that feature is off nobody is attached here, and nobody else gets in.
import type { Edge } from '../edge.ts';
import { guestId } from './client.ts';
import type { RelaySettings } from './dashboard.ts';
import type { InstanceDirectory } from './directory.ts';

/** Whether a machine on a relay is a friend's, and not one of this account. */
export const isGuest = (name: string): boolean => guestId.test(name);

/** Which tub answers at an address or port a friend shares, by `web:<address>` or `ports`. */
export type Forwards = Partial<Record<string, { hostname?: string; tub: string; port: number; peer: string; udp: boolean; publicPort: number }>>;

export type ShareNews = Awaited<ReturnType<InstanceDirectory['nextPair']>>;

/** What the feature brings. */
export interface SharePart {
  /** The domain a friend lends, for the addresses of tubs here. */
  readonly friend: NonNullable<Edge['friendProvider']>;
  /** Run every few seconds: opens and closes the channels to a friend's relay. */
  refresh(): Promise<void>;
  /** What the directory says of the friends who use this relay, each time it was asked. */
  heard(news: ShareNews): Promise<void>;
}

/** What the relay offers it. */
export type ShareDesk = Pick<RelaySettings, 'edge' | 'directory' | 'pipe' | 'file' | 'save' | 'forget' | 'view' | 'switches' | 'exclusive' | 'inUse' | 'bind' | 'allow' | 'join' | 'attach' | 'pollConnect'>;
