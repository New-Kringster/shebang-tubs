// The parts of motion (https://motion.dev) bundled in motion.js that the dashboard uses.
type Target = Element | Element[] | NodeListOf<Element>;
type Keyframes = Record<string, string | number | (string | number)[]>;
interface Options {
  duration?: number;
  delay?: number | ((i: number, total: number) => number);
  ease?: string | number[];
  type?: 'spring';
  bounce?: number;
  visualDuration?: number;
  repeat?: number;
}
export function animate(target: Target, keyframes: Keyframes, options?: Options): { finished: Promise<unknown>; stop(): void; cancel(): void };
export function stagger(each: number, options?: { start?: number; from?: 'first' | 'last' | 'center' | number }): (i: number, total: number) => number;
export function spring(options?: { bounce?: number; visualDuration?: number; duration?: number }): unknown;
