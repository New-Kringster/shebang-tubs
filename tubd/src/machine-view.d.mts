export type ViewQuery =
  | { view: 'machine'; range: '1h' | '24h' | '7d' }
  | { view: 'app'; name: string; range: '1h' | '24h' | '7d' }
  | { view: 'logs'; name: string; service?: string };
export type MachineView = Record<string, unknown> & { view: ViewQuery['view'] };
export const RANGES: string[];
export const LOG_BYTES: number;
export function viewQuery(q: unknown): ViewQuery | undefined;
export function webAddress(v: unknown): string | undefined;
export function cleanView(query: ViewQuery, value: unknown): MachineView;
export function buildView(query: ViewQuery, read: (path: string) => Promise<unknown>): Promise<MachineView>;
