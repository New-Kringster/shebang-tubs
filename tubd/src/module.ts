// What a module may import from Tubs, as `tubd/module` (package.json's exports). A module is a feature that starts, stops
// and is replaced while the rest of Tubs runs: docs/superpowers/specs/2026-12-29-modules-design.md has the rules. Its
// folder imports its own files, Node and this, nothing else (test/modules-rule.test.ts).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Action, CallCtx } from './actions/registry.ts';
import type { Infer, Shape } from './actions/schema.ts';

export { TubError } from './errors.ts';
export { s } from './actions/schema.ts';
export { readAll } from './actions/util.ts';
export { run } from './run.ts';
export type { Snapshot } from './snapshots.ts';
export type { SnapshotShelf } from './snapshot-shelf.ts';
export type { AgentRoster } from './agents.ts';
export { addressLabel, shareBindings, shareRules, webNames, webPort, type ShareRules } from './relay/share-policy.ts';
export { isGuest, type Forwards, type ShareDesk, type ShareNews, type SharePart } from './relay/share-desk.ts';
export { GitHubError, checkRepoName, type CodeAccount, type CodeHostDesk, type GitHubStatus, type Pull, type Repo } from './code-host.ts';
export { COLLECT_PATH, IDLE_SCRIPT, SCRIPT_MAX_AGE, SCRIPT_PATH, type VisitCounter, type VisitDesk, type VisitTotals } from './visits.ts';
export { ALERT_EVENTS, type Alert, type AlertDesk, type AlertEvent, type AlertInput, type AlertLimits, type AlertReceiver } from './alert-desk.ts';
export type { CallCtx } from './actions/registry.ts';

/** Where a module gets what it needs, and where it leaves everything it adds, so it can be undone. */
export interface ModuleContext {
  /** Something the core offers, by name. Look up what can change each time it is used. */
  use<T>(name: string): T;
  /** A file or folder of its own, kept when it stops. */
  path(name: string): string;
  /** Undoes something this module added. Run in reverse order when it stops, or when its start fails. */
  onStop(undo: () => unknown): void;
  /** Runs `fn` every `ms` until the module stops. A failure is logged. */
  every(ms: number, fn: () => unknown): void;
  /** Serves a port until the module stops, once requests under way are through. */
  listen(at: { port: number; host: string }, handler: (req: IncomingMessage, res: ServerResponse) => unknown): Promise<void>;
  /** Logs a line with the module's name. */
  log(message: string): void;
}

/** An action as in src/actions/catalog/, except that its handler gets what the module's `start` returned. */
export type ModuleAction<T, S extends Shape = Shape> = Omit<Action<S>, 'run' | 'module'> & {
  run(input: Infer<S>, ctx: CallCtx, self: T): Promise<unknown> | unknown;
};

export interface Module<T extends object = object> {
  /** Lowercase, and the same for good: its folder and the owner's choice are kept under it. */
  id: string;
  /** What people call it. */
  title: string;
  /** What it is for, on its row in Settings. A few words, no full stop. */
  about: string;
  /** The owner turns what it does on and off in a place of its own. Settings › Features leaves it out while it runs. */
  ownSwitch?: true;
  /** Only the signed-in owner turns it on, never an agent, whatever access it has. */
  ownerOnly?: true;
  actions: readonly ModuleAction<T>[];
  /** Files it kept in the state folder itself from before it was a module. They stay there. */
  older?: readonly string[];
  /** Does all its work here, none on import, and returns what its actions work with. */
  start(ctx: ModuleContext): Promise<T> | T;
  /** Removes what outlives Tubs, such as a container. Run when Tubs starts and this is off. */
  clear?(ctx: Pick<ModuleContext, 'use' | 'path' | 'log'>): Promise<void> | void;
  /** What turning it off touches, such as "12 links". Tubs asks first when there is something. */
  losing?(self: T): string | undefined;
  /** What happens to that: the rest of the sentence, such as "will stop working." */
  without?: string;
}

export const defineModule = <T extends object>(module: Module<T>): Module<T> => module;

/** Defines actions for a module whose `start` returns a T, keeping each input's type through to its handler. */
export const actionsFor = <T extends object>() => <const S extends Shape>(a: ModuleAction<T, S>): ModuleAction<T> => a as unknown as ModuleAction<T>;
