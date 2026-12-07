// The part of @xterm/addon-fit the dashboard uses.
import type { ITerminalAddon, Terminal } from './xterm.mjs';
export class FitAddon implements ITerminalAddon {
  activate(terminal: Terminal): void;
  dispose(): void;
  fit(): void;
  proposeDimensions(): { cols: number; rows: number } | undefined;
}
