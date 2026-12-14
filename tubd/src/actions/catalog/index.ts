// Every action tubd offers, in one registry (see ../registry.ts).
import { Registry } from '../registry.ts';
import { instanceActions } from './instance.ts';
import { tubActions } from './tubs.ts';

export const registry = new Registry([...instanceActions, ...tubActions]);
