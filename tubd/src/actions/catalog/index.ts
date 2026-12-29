// Every action tubd offers, in one registry (see ../registry.ts).
import { builtIn } from '../../modules/index.ts';
import { moduleActions } from '../../modules/host.ts';
import { Registry } from '../registry.ts';
import { fleetActions } from './fleet.ts';
import { sshActions } from './ssh.ts';
import { instanceActions } from './instance.ts';
import { moduleSwitches } from './modules.ts';
import { tubActions } from './tubs.ts';
import { uiActions } from './ui.ts';

export const registry = new Registry([...instanceActions, ...tubActions, ...fleetActions, ...uiActions, ...sshActions, ...moduleSwitches]);
for (const m of builtIn) registry.replace(m.id, moduleActions(m));
