import { cdnActions } from './cdn.ts';
// Every action tubd offers, in one registry (see ../registry.ts).
import { Registry } from '../registry.ts';
import { fleetActions } from './fleet.ts';
import { sshActions } from './ssh.ts';
import { instanceActions } from './instance.ts';
import { tubActions } from './tubs.ts';
import { uiActions } from './ui.ts';

export const registry = new Registry([...instanceActions, ...tubActions, ...fleetActions, ...cdnActions, ...uiActions, ...sshActions]);
