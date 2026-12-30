// Every module Tubs comes with, in the order Settings shows them. They start together. Adding one is a folder here and a line below.
import alerts from './alerts/module.ts';
import analytics from './analytics/module.ts';
import cdn from './cdn/module.ts';
import github from './github/module.ts';
import offsite from './offsite/module.ts';
import registries from './registries/module.ts';
import sharing from './sharing/module.ts';
import ssh from './ssh/module.ts';
import type { AnyModule } from './host.ts';

export const builtIn: readonly AnyModule[] = [cdn, github, analytics, alerts, registries, sharing, ssh, offsite];
