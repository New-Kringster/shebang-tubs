// Every module Tubs comes with, in the order Settings shows them. They start together. Adding one is a folder here and a line below.
import cdn from './cdn/module.ts';
import registries from './registries/module.ts';
import type { AnyModule } from './host.ts';

export const builtIn: readonly AnyModule[] = [cdn, registries];
