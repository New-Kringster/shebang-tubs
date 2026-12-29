// Every module Tubs comes with, in the order they start. Adding one is a folder here and a line below.
import cdn from './cdn/module.ts';
import type { AnyModule } from './host.ts';

export const builtIn: readonly AnyModule[] = [cdn];
