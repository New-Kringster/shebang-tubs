// Isolated world only. No bridge, fleet records or Desktop IPC exposed to the page.
if (process.isMainFrame) {
  const { ipcRenderer } = require('electron');
  const flag = process.argv.find((s) => s.startsWith('--defaults='));
  const { origin, preferences: p, owned } = flag ? JSON.parse(flag.slice(11)) : {};
  if (location.origin === origin) {
    if (p && !localStorage.getItem('desktop.seeded')) {
      const set = (k, v) => {
        if (v !== undefined && localStorage.getItem(k) === null) localStorage.setItem(k, v);
      };
      set('tubs.view', p.view);
      set('tubs.webChoice', p.webChoice);
      set('tubd.overview.mode', p.overview);
      if (typeof p.advanced === 'boolean') set('tubs.advanced', p.advanced ? '1' : '0');
      localStorage.setItem('desktop.seeded', '1');
    }
    window.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.tubsDesktop = 'true';
      if (owned) document.documentElement.dataset.tubsOwned = 'true';
      if (location.protocol === 'http:') {
        document.addEventListener('click', e => {
          if (e.isTrusted && location.hash === '#/fleet/connect' && e.target.closest?.('button[data-open-connect]'))
            ipcRenderer.send('instance-connect');
        }, true);
        ipcRenderer.on('connect-return', () => {
          if (location.origin === origin && location.hash === '#/fleet/connect')
            document.querySelector('.connect-body')?.dispatchEvent(new Event('desktop-connect-return'));
        });
      }
      // Project the available actions of this instance into the single,
      // trusted rail. Keep tubd's own handlers and route guards authoritative.
      const main = document.querySelector('main'), drawn = () => !main?.querySelector(':scope > .loading');
      const drawing = new MutationObserver(() => {
        if (!drawn()) return;
        drawing.disconnect();
        ipcRenderer.send('workspace-ready');
      });
      if (drawn()) ipcRenderer.send('workspace-ready');
      else drawing.observe(main, { childList: true });
      const nav = document.querySelector('.workspace > nav.nav');
      if (!nav?.querySelector('[data-nav=overview]') || !nav.querySelector('[data-nav=tubs]')) return;
      const controls = {
        overview: '[data-nav=overview]',
        tubs: '[data-nav=tubs]',
        cdn: '[data-nav=cdn]',
        mesh: '[data-nav=fleet]',
        settings: '[data-nav=settings]',
        search: '#goto',
        activity: '#receipts',
        owner: '[data-nav=account]',
      };
      const available = () => !nav.hidden && !document.body.matches('.onboarding, .at-door');
      document.documentElement.dataset.tubsWorkspace = 'true';
      // Listen only inside Tubs' open search dialog, before its own handler
      // closes it. Never expose Desktop IPC or accept a destination URL.
      function selectTool(event) {
        if (!event.isTrusted || event.repeat || !available() || location.origin !== origin) return;
        const dialog = document.querySelector('dialog.goto:modal');
        if (!dialog || !dialog.contains(event.target)) return;
        let option;
        if (event.type === 'click') option = event.target.closest('[role=option]');
        else if (event.key === 'Enter' && !event.isComposing && event.target.matches('input[role=combobox]'))
          option = dialog.querySelector('[role=option][aria-selected=true]');
        const key = option?.dataset.desktopTool;
        if (key && key.length <= 12) ipcRenderer.send('workspace-tool', key);
      }
      document.addEventListener('click', selectTool, true);
      document.addEventListener('keydown', selectTool, true);
      const frame = new CSSStyleSheet();
      frame.replaceSync(`
        .workspace > nav.nav { display: none !important; }
        body:not(.at-door, .onboarding) .workspace:has(.nav:not([hidden])) {
          display: block; padding: 10px; --workspace-height: calc(100dvh - 20px);
        }
        html:has(.workspace .rail) { scroll-padding-bottom: 10px; }
        .workspace .network-workspace { height: var(--workspace-height); }
        .workspace #account-actions { inset: 0 10px auto auto; }
        /* A rotated monitor can be wide enough for the side column, but
           stretching its cards across that height separates related data.
           Use the dashboard's two-column instruments below the main chart. */
        @media (max-aspect-ratio: 4/5) {
          @container overview (min-width: 680px) {
            .overview .tide-board {
              grid-template-columns: minmax(0, 1fr);
              max-height: min(158cqw, 2180px);
            }
            .overview .tide-side {
              grid-template-columns: repeat(2, minmax(0, 1fr));
              grid-template-rows: auto auto; height: auto; min-height: 0;
            }
            .overview .tide-side :is(.ov-apps, .ov-mesh) {
              container-type: normal; max-height: clamp(332px, 36cqw, 520px);
            }
          }
        }
        /* The native rail and title bar already take up space. Keep the
           next action visible on long steps, including domain setup. */
        html[data-tubs-owned] body.onboarding .workspace main:has(.steps) {
          padding-block: clamp(22px, 4vh, 70px) 24px;
        }
        html[data-tubs-owned]:has(.wizard-nav) { scroll-padding-bottom: 94px; }
        html[data-tubs-owned] .wizard-nav {
          position: sticky; bottom: 12px; z-index: 2; padding: 10px;
          border-radius: 22px; background: color-mix(in srgb, var(--ground) 93%, transparent);
          backdrop-filter: blur(12px); box-shadow: inset 0 0 0 1px var(--edge);
        }
        html[data-tubs-owned] body.onboarding .steps {
          align-items: center; gap: 8px; margin-bottom: 24px;
        }
        html[data-tubs-owned] .steps li:not(.on) {
          min-width: 34px; min-height: 34px; justify-content: center;
          font-size: 0; gap: 0; padding: 6px;
        }
        @media (min-height: 1100px) and (orientation: portrait) {
          html[data-tubs-owned] body.onboarding .workspace main:has(.steps) {
            padding-top: clamp(110px, 14vh, 270px);
          }
        }
      `);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, frame];
      if (owned) document.addEventListener('mouseover', e => {
        const step = e.target.closest?.('.onboarding .steps li:not(.on)');
        if (step && !step.title) step.title = step.textContent.trim();
      });
      // Keep a machine's custom mark and its owner's portrait recognizable.
      // Only send a small square of pixels. No image URL, HTML or stylesheet
      // from a machine is ever rendered or loaded by the privileged window.
      const marks = new Map();
      async function mark(kind, element) {
        if (marks.get(kind) === element) return;
        marks.set(kind, element);
        const emit = pixels => {
          if (marks.get(kind) === element && location.origin === origin)
            ipcRenderer.send('workspace-mark', kind, pixels);
        };
        if (!element) return emit(null);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 64;
        const ctx = canvas.getContext('2d');
        const mask = element.querySelector('i');
        let photo = element.querySelector('.account-photo') || element.querySelector(':scope > img');
        try {
          if (mask) {
            const path = /^url\("(\/v1\/icons\/[a-z0-9-]{1,64}\.svg)"\)$/.exec(mask.style.maskImage)?.[1];
            if (!path) return emit(null);
            photo = new Image();
            photo.src = origin + path;
          }
          if (!photo || new URL(photo.src).origin !== origin) throw Error();
          await photo.decode();
          // Size the destination only. A viewBox-only SVG has no intrinsic
          // pixel crop and Chromium otherwise paints it into one corner.
          const scale = (mask ? 36 : 64) / Math.min(photo.naturalWidth, photo.naturalHeight);
          const width = photo.naturalWidth * scale, height = photo.naturalHeight * scale;
          ctx.drawImage(photo, (64 - width) / 2, (64 - height) / 2, width, height);
          if (mask) {
            ctx.globalCompositeOperation = 'source-in';
            ctx.fillStyle = getComputedStyle(mask).backgroundColor;
            ctx.fillRect(0, 0, 64, 64);
          }
          emit(ctx.getImageData(0, 0, 64, 64).data.buffer);
        } catch {
          // External providers may have no readable image. Use Tubs' initial.
          const initial = element.querySelector('.account-initial')?.textContent?.trim().slice(0, 1);
          if (!initial) return emit(null);
          canvas.width = 64;
          ctx.fillStyle = '#304d47';
          ctx.fillRect(0, 0, 64, 64);
          ctx.fillStyle = '#b5f4dd';
          ctx.font = '650 30px Archivo, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(initial, 32, 43);
          emit(ctx.getImageData(0, 0, 64, 64).data.buffer);
        }
      }
      let sent;
      function update() {
        const keys = Object.keys(controls).filter(key => {
          const el = nav.querySelector(controls[key]);
          return el && !el.hidden;
        });
        const badge = nav.querySelector('#unseen:not([hidden])');
        const navigation = available() ? {
          keys,
          // Desktop's own "fleet" is its list of every machine.
          current: nav.querySelector('[data-nav][aria-current="page"]')?.dataset.nav.replace('fleet', 'mesh'),
          unread: badge?.textContent?.slice(0, 3),
          failed: badge?.dataset.tone === 'bad',
        } : null;
        const value = JSON.stringify(navigation);
        if (sent !== value) {
          sent = value;
          ipcRenderer.send('workspace-navigation', navigation);
        }
        void mark('instance', navigation && nav.querySelector('.helm .instance-mark:not(.sailor)'));
        void mark('owner', navigation && nav.querySelector('[data-nav=account] .account-portrait'));
      }
      const changes = new MutationObserver(update);
      changes.observe(nav, {
        subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['hidden', 'aria-current', 'data-tone'],
      });
      changes.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      update();
      const closeMenu = () => document.querySelector('#account-actions:popover-open')?.hidePopover();
      ipcRenderer.on('workspace-park', () => {
        closeMenu();
        document.querySelector('dialog.goto:modal')?.close();
      });
      ipcRenderer.on('workspace-navigate', (_event, key, tub) => {
        if (!available() || location.origin !== origin || !Object.hasOwn(controls, key)) return;
        const button = nav.querySelector(controls[key]);
        if (!button || button.hidden) return;
        // A modal confirmation still owns the interaction. Never navigate
        // behind it or close it on behalf of the user.
        const modal = document.querySelector('dialog:modal');
        if (modal?.matches('.goto') && key !== 'search') modal.close();
        else if (modal) return (modal.querySelector('input[role=combobox]') ?? modal).focus();
        if (key !== 'owner') closeMenu();
        if (key === 'tubs' && tub) {
          location.hash = '#/tub/' + encodeURIComponent(tub);
          return;
        }
        // The close event that removes search can be delayed while a
        // view is hidden. A second shortcut must work immediately.
        if (key === 'search') document.querySelector('dialog.goto:not([open])')?.remove();
        button.click();
        if (key === 'owner') document.querySelector('#account-actions:popover-open .menu-item')?.focus();
      });
    });

    // One explicit request from the trusted picker, on this machine's
    // console route only. tubd still performs authorization and the upgrade.
    ipcRenderer.once('open-service', (_event, { route, service }) => {
      const observer = new MutationObserver(select);
      const stop = () => {
        observer.disconnect();
        clearTimeout(timer);
      };
      const timer = setTimeout(stop, 15000);
      function select() {
        if (location.href !== route) return stop();
        const picker = document.querySelector('.console-head select.term-pick');
        if (!picker || picker.disabled || ![...picker.options].some((o) => o.value === service)) return;
        stop();
        picker.value = service;
        picker.closest('.console-head').querySelector('button:not(:disabled)')?.click();
      }
      observer.observe(document, { childList: true, subtree: true });
      select();
    });
  }
}
