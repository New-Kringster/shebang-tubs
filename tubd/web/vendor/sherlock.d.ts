// The helper's interface (web/vendor/sherlock.js, copied from sherlock).
export interface SherlockMount {
  frame: HTMLIFrameElement;
  setTheme(theme: Record<string, string | number | boolean>): void;
  destroy(): void;
}
export function mountSherlock(
  container: HTMLElement,
  options: {
    src: string;
    theme?: Record<string, string | number | boolean>;
    origin?: string;
    title?: string;
    minHeight?: number;
    onRedirect?: (url: string) => void;
    onError?: (message: string) => void;
    onReady?: () => void;
  },
): SherlockMount;
