// Copied unchanged from https://dash.shebang.pro/embed/sherlock.js (the platform code, then in sherbang and now in New-Kringster/shebang-services under platform/); auth.shebang.pro/embed/sherlock.js serves the same file. The dashboard passes origin, so its default below is not used.
// tubd's Content-Security-Policy loads scripts only from the dashboard itself, so the helper is served from here.
// Sign in with shebang, embedded. https://docs.shebang.pro/sherlock/sign-in-with-sherlock-embed
//
//   import { mountSherlock } from "https://dash.shebang.pro/embed/sherlock.js";
//   const signIn = mountSherlock(document.querySelector("#signin"), {
//     src: "/auth/shebang/embed",          // your route that answers with a redirect to /embed/signin
//     theme: { layout: "plain", accent: "#ff2e2e" },
//   });
//   signIn.setTheme({ mode: "light" });  // later, without reloading
//
// The frame grows to fit its content. When the person is signed in, the
// frame sends your redirect_uri with code and state, and this script goes
// there (or calls onRedirect, if you pass one). It only takes messages from
// sherlock's origin and from its own frame, and only follows a URL on this
// page's own origin.

const SHERLOCK = "https://dash.shebang.pro";

/**
 * @param {HTMLElement} container
 * @param {{ src: string, theme?: Record<string, string | number | boolean>, origin?: string,
 *   title?: string, minHeight?: number,
 *   onRedirect?: (url: string) => void, onError?: (message: string) => void, onReady?: () => void }} options
 */
export function mountSherlock(container, options) {
  const origin = options.origin ?? SHERLOCK;
  const src = new URL(options.src, window.location.href);
  for (const [key, value] of Object.entries(options.theme ?? {})) src.searchParams.set(key, String(value));

  const frame = document.createElement("iframe");
  frame.src = src.toString();
  frame.title = options.title ?? "Sign in with shebang";
  frame.style.cssText = `display:block;width:100%;border:0;background:transparent;height:${options.minHeight ?? 360}px`;
  // A frame only shows through to the page when both agree on color-scheme.
  const scheme = (mode) => (mode === "light" ? "light" : mode === "auto" ? "light dark" : "dark");
  frame.style.colorScheme = scheme(options.theme?.mode);
  container.replaceChildren(frame);

  function onMessage(event) {
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (!data || data.source !== "sherlock") return;
    if (data.type === "resize" && Number.isFinite(data.height)) frame.style.height = `${Math.max(0, Math.ceil(data.height))}px`;
    else if (data.type === "ready") options.onReady?.();
    else if (data.type === "error") options.onError?.(String(data.message ?? ""));
    else if (data.type === "redirect" && typeof data.url === "string") {
      const url = new URL(data.url);
      if (url.origin !== window.location.origin) return;
      if (options.onRedirect) options.onRedirect(url.toString());
      else window.location.assign(url.toString());
    }
  }
  window.addEventListener("message", onMessage);

  return {
    frame,
    setTheme(theme) {
      if (theme.mode) frame.style.colorScheme = scheme(theme.mode);
      const strings = Object.fromEntries(Object.entries(theme).map(([key, value]) => [key, String(value)]));
      frame.contentWindow?.postMessage({ source: "sherlock-host", type: "theme", theme: strings }, origin);
    },
    destroy() {
      window.removeEventListener("message", onMessage);
      frame.remove();
    },
  };
}
