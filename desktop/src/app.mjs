import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, session, shell, safeStorage, powerMonitor } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { check, Notice, post, Unreachable } from './common.mjs';
import { approval, auth, defaults, services, signIn, DefaultsSync } from './connect.mjs';
import { leaderDefaults } from './leader-defaults.mjs';
import { Dashboard, isolated } from './dashboard.mjs';
import { DashboardSessions } from './dashboard-session.mjs';
import { Fleet, FleetSessionExpired, portal } from './fleet.mjs';
import { Gateways } from './gateway.mjs';
import { LiveViews } from './live.mjs';
import { changeShared, readShared } from './shared-settings.mjs';
import { HostTerminal, runningServices, sshTarget } from './terminal.mjs';
import { LocalNode, suggestedName } from './local-node.mjs';
import { dockerHelp, dockerOffer, helpWithDocker } from './docker-setup.mjs';
import { initialMode, machineName, deviceProfile, readDevice, welcomePath } from './desktop-mode.mjs';
import { AccountStore, SessionExpired } from './account-store.mjs';
import { Nearby } from './nearby.mjs';
import { PairOffer } from './offer.mjs';
import { Pairing } from './pairing.mjs';
import { agentBrief, createSite, Development } from './project.mjs';

const here = import.meta.dirname;
const entry = pathToFileURL(join(here, '../ui/index.html')).href;
function protect(win) {
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.session.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  wc.session.setPermissionCheckHandler(() => false);
  const block = (event) => event.preventDefault();
  const target = wc.session;
  target.on('will-download', block);
  win.on('closed', () => target.removeListener('will-download', block));
}

function preview(project) {
  check(project?.summary.preview);
  const partition = 'preview-' + randomUUID();
  const s = session.fromPartition(partition);
  s.protocol.handle('https', (req) => project.respond(req.url));
  s.webRequest.onBeforeRequest((details, next) => next({ cancel: !details.url.startsWith('https://preview.invalid/') }));
  const win = new BrowserWindow({
    title: 'Local preview',
    width: 900,
    height: 650,
    webPreferences: { ...isolated, partition },
  });
  protect(win);
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('https://preview.invalid/')) event.preventDefault();
  });
  win.on('closed', () => s.protocol.unhandle('https'));
  return win.loadURL('https://preview.invalid/');
}

export async function run({
  begin,
  watchNearby,
  localServer = false,
  engine,
  client,
  sshClient,
  portalUrl = portal,
  issuer = auth,
  servicesUrl = services,
  open = (url) => shell.openExternal(url),
}) {
  await app.whenReady();
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  const path = join(app.getPath('userData'), 'fleet.json');
  const data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { machines: [], defaults: { version: 1 } };
  const hasController = () => existsSync(join(app.getPath('userData'), 'this-computer.json'));
  let desktopMode = localServer ? initialMode(data, hasController()) : undefined;
  let configuring = desktopMode === null;
  let invitation, pendingLink;
  // Set while Tubs makes the setup choices itself.
  let quick;
  const device = () => {
    const local = data.machines.find(m => m.owned);
    const current = readDevice(data.device, local?.name ?? suggestedName());
    if (!local) return current;
    return readDevice({ ...(local.profile || current), name: local.name || current.name }, current.name);
  };
  const persist = () => {
    writeFileSync(path + '.tmp', JSON.stringify(data), { mode: 0o600 });
    renameSync(path + '.tmp', path);
  };
  let computer, node, startingHere, retryHere, hereTask;
  const dashboardSessions = new DashboardSessions();
  // Every machine linked to this account, without an address or a sign-in.
  const gateways = new Gateways({
    base: portalUrl,
    authorize: async rejected => {
      const owner = account;
      check(owner && !paused && !quitting, 'Sign in to Shebang Connect.');
      return owner.authorize ? owner.authorize(rejected) : owner.accessToken;
    },
    ports: data.ports ??= {},
    savePorts: persist,
    changed: id => { pushFleet(); if (!gateways.via(id)) cutOff(); },
    extra: remoteId => data.machines.filter(m => m.remoteId === remoteId && m.origin && !m.owned).map(m => m.origin),
  });
  const fleet = new Fleet(
    data.machines,
    persist,
    async ({ id, origin, gateway, remoteId }) => {
      if (gateway) return gateways.cookie(remoteId);
      if (data.machines.some(m => m.id === id && m.owned) &&
          (node?.origin !== origin || !await verifiedLocal())) return;
      const jar = session.fromPartition('persist:machine-' + id).cookies;
      return dashboardSessions.read(jar, origin, () =>
        !quitting && !win.isDestroyed() && win.isFocused() && !win.isMinimized() &&
        (live.watching(id) || dashboard.state?.id === id && !dashboard.parked && !dashboard.state.failed) &&
        data.machines.some(m => m.id === id && m.origin === origin && (!m.owned || !data.signedOutHere)) &&
        powerMonitor.getSystemIdleTime() < 120);
    },
    portalUrl,
    gateways,
  );
  const development = new Development();
  fleet.remoteOnly = desktopMode === 'remote';
  let leaderSync;
  let account, sync, expiredSync, job, busy, quitting, copied, timer;
  let paused = false, unavailable = false, remembered = false, resuming, restored = false, lastRefresh = 0;
  const vault = new AccountStore(app.getPath('userData'), safeStorage, issuer);
  let lifetime, expired = false, restoring = existsSync(vault.path);
  function clearClipboard() {
    clearTimeout(timer);
    if (copied && clipboard.readText() === copied) clipboard.clear();
    copied = undefined;
  }
  function copy(value) {
    clearClipboard();
    clipboard.writeText(value);
    copied = value;
    timer = setTimeout(clearClipboard, 60000);
  }
  const pair = new Pairing(begin, copy, changed);
  const win = new BrowserWindow({
    title: 'Tubs Desktop',
    icon: join(here, '../ui/assets/tubbie.png'),
    backgroundColor: '#1b1c1e',
    width: 1120,
    height: 790,
    minWidth: 360,
    minHeight: 550,
    show: false,
    webPreferences: { ...isolated, preload: join(here, 'preload.cjs') },
  });
  protect(win);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.show());
  app.on('second-instance', () => {
    win.restore();
    win.focus();
  });

  const seen = () => !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  const live = new LiveViews(fleet, message => {
    if (!quitting && !win.isDestroyed()) win.webContents.send('view', message);
  }, { visible: seen });
  win.on('closed', () => live.close());

  function state() {
    return {
      lastView: 'lastView' in data || !data.selectedId ? data.lastView : { id: data.selectedId },
      machines: fleet.view(),
      desktopMode,
      device: localServer ? device() : undefined,
      hasController: localServer && hasController(),
      computer,
      dashboard: dashboard.state,
      preferences: data.defaults,
      account: account?.label,
      expired, restoring, keychainPaused: vault.keychainPaused,
      ...syncState(),
      pairing: pair.view(),
      available: !!begin,
      nearbyEnabled: watchNearby ? !data.ignoreNearby : undefined,
      hints: nearby.view(),
      project: development.project?.summary,
      review: development.review,
      remote: !!account && !paused,
      remembered,
      unavailable,
      newControl: newControl(),
    };
  }
  function changed() {
    if (copied && !pair.view()?.command && !pair.view()?.saved) clearClipboard();
    if (!win.isDestroyed()) win.webContents.send('changed', state());
    live.sync();
    const attached = pair.view()?.address;
    if (attached) nearby.mute(nearby.view().filter(h => h.address === attached).map(h => h.key));
    updateOffer();
  }
  async function pick() {
    return (await dialog.showOpenDialog(win, { properties: ['openDirectory'] })).filePaths[0];
  }
  async function confirm(message, detail, label) {
    const answer = await dialog.showMessageBox(win, {
      message,
      detail,
      type: 'warning',
      buttons: ['Cancel', label],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return answer.response === 1;
  }
  const ssh = new HostTerminal((message) => {
    if (!win.isDestroyed()) win.webContents.send('ssh-output', message);
  }, sshClient);
  win.webContents.ipc.on('ssh-input', (event, value) => {
    if (event.senderFrame === win.webContents.mainFrame && event.senderFrame?.url === entry && value) ssh.receive(value);
  });
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
    if (!inPlace && main) ssh.close();
  });
  win.on('closed', () => ssh.close());

  // A search selection can open a tab. Only the trusted picker knows
  // about other machines. The page cannot supply an instance or arguments.
  const dashboard = new Dashboard(win, changed, open, confirm, (key, id) => {
    if (!quitting && !busy && !pair.pending && !development.review && dashboard.state?.id === id)
      win.webContents.send('choose', key, id);
  }, id => fleet.invalidateList(id), (id, step) => {
    const machine = data.machines.find(m => m.owned && m.id === id);
    if (machine?.setupStep && machine.setupStep !== step) {
      machine.setupStep = step;
      persist();
    }
  });
  let stopWatching, expiry, quietUntil = 0;
  function background(patch) {
    if (!win.isDestroyed()) win.webContents.send('background', patch);
  }
  function localStatus(stage, title, description, extra = {}) {
    computer = { stage, title, description, name: node?.record?.name || suggestedName(), ...extra };
    background({ computer, machines: fleet.view() });
  }
  function loadLocal() {
    if (node) return;
    try {
      node = new LocalNode({
        profile: app.getPath('userData'), engine,
        context: app.isPackaged ? join(process.resourcesPath, 'server') : join(here, '../.runtime/server'),
        progress: (title, description) => localStatus('starting', title, description),
      });
      computer = { stage: 'checking', name: suggestedName() };
    } catch {
      computer = { stage: 'error', title: 'Local server unavailable', description: 'Reinstall Desktop to restore the server files.' };
    }
  }
  if (desktopMode === 'full') loadLocal();
  const ownMachine = () => data.machines.find(m => m.owned);
  let checkingLocal, guarded, lastHealthy = 0;
  // Never send a saved cookie to a loopback port just because it responds.
  // The profile, Docker controller and exact published binding must agree.
  async function verifiedLocal(assets = false) {
    if (!node || quitting || computer?.stage !== 'running') return false;
    if (assets && Date.now() - lastHealthy < 1200) return true;
    if (checkingLocal) return checkingLocal;
    const active = computer;
    checkingLocal = (async () => {
      let stage = 'stopped';
      try {
        if (await node.running()) {
          if (active !== computer) return false;
          lastHealthy = Date.now();
          return true;
        }
      } catch { stage = 'error'; }
      if (quitting || active !== computer || busy === 'stopHere') return false;
      lastHealthy = 0;
      fleet.live.set(active.id, { status: 'Offline' });
      localStatus(stage, stage === 'error' ? 'Docker is unavailable' : 'This computer', stage === 'error' ? 'Check Docker. Your saved settings are still here.' : undefined);
      clearTimeout(retryHere);
      retryHere = setTimeout(() => ensureHere(), 3000);
      return false;
    })().finally(() => { checkingLocal = undefined; });
    return checkingLocal;
  }
  function monitorLocal(machine) {
    const partition = session.fromPartition('persist:machine-' + machine.id);
    if (guarded === partition) return;
    guarded = partition;
    const filter = { urls: ['http://127.0.0.1/*', 'ws://127.0.0.1/*'] };
    partition.webRequest.onBeforeRequest(filter, (details, next) => {
      const target = new URL(details.url);
      if (target.host !== new URL(machine.origin).host) return next({ cancel: true });
      void verifiedLocal(details.method === 'GET').then(ok => next({ cancel: !ok }), () => next({ cancel: true }));
    });
    partition.webRequest.onCompleted(filter, details => {
      if (details.url === machine.origin + '/v1/onboarding' && details.method === 'POST' &&
          details.statusCode >= 200 && details.statusCode < 300 && machine.setupStep) {
        delete machine.setupStep;
        persist();
        // The guide is done. Show the apps on the machine's own page.
        if (dashboard.state?.id === machine.id && !dashboard.parked && !win.isDestroyed()) win.webContents.send('choose', 'open', machine.id);
        return;
      }
      if (details.url !== machine.origin + '/v1/session' || details.statusCode >= 300) return;
      if (details.method === 'DELETE') {
        data.signedOutHere = true;
        persist();
        fleet.live.set(machine.id, { status: 'Sign in' });
        pushFleet();
      } else if (details.method === 'POST' && data.signedOutHere) {
        delete data.signedOutHere;
        persist();
      } else return;
      refresh(true);
    });
  }
  async function localSession(machine) {
    const jar = session.fromPartition('persist:machine-' + machine.id).cookies;
    const { token, seconds } = await node.login();
    await jar.set({ url: machine.origin, name: 'tubd_session', value: token, path: '/', httpOnly: true,
      sameSite: 'strict', expirationDate: Math.floor(Date.now() / 1000) + seconds - 60 });
    await jar.flushStore();
    if (data.signedOutHere) {
      delete data.signedOutHere;
      persist();
    }
  }
  // The installer can take minutes. Obtain approval after the private
  // owner is live. The bearer never enters the controller or the renderer.
  async function linkHere() {
    const intent = pendingLink;
    const machine = ownMachine();
    check(machine && computer.stage === 'running' && intent);
    try {
      if (intent.source === 'connect') {
        check(account === intent.account && !paused && !!account, 'Sign in to the original account from Connect.');
        const status = await fleet.direct(machine, 'connect');
        check(!status.connected || status.subject === account.subject && status.id && !status.enabled);
        const ticket = await approval(account, portalUrl, intent.remote ? 'manage' : 'show', status.id ?? null, true,
          intent.role, status.viewAvailable === true);
        check(pendingLink === intent && account === intent.account && !paused);
        const joined = await fleet.direct(machine, 'connect', post(ticket.permission), 20000);
        check(joined.id === ticket.id);
        await refreshRemote();
      } else {
        await fleet.direct(machine, 'leader', post({ action: 'join', invitation: intent.invitation, role: intent.role }), 20000);
      }
      pendingLink = undefined;
      delete computer.linkError;
      fleet.live.delete(machine.id);
      await fleet.inspect({ ...machine }, true);
      if (intent.syncDefaults && !sync && !leaderSync && !expiredSync?.saved) {
        if (intent.source === 'connect' && account === intent.account && client) enableSync();
        if (intent.source === 'direct') {
          const group = fleet.row(machine.id).leader?.group;
          if (group) syncLeader({ id: machine.id, group });
        }
        checkDefaults(true);
      }
    } catch {
      if (pendingLink !== intent) return;
      computer.linkError = intent.source === 'connect'
        ? 'Connect couldn’t link this computer. Try again or finish later in Settings → Connect.'
        : 'Check that your leader is online. You can use a new invitation in Settings → Connect.';
    }
  }
  function ensureHere(mode = 'check', name) {
    if (!node || desktopMode !== 'full' || quitting || hereTask) return hereTask;
    clearTimeout(retryHere);
    hereTask = (async () => {
      const info = await node.check();
      if (mode === 'check' && !info.owned) {
        return localStatus('available', 'This computer', undefined, { existing: info.existing });
      }
      if (mode === 'check' && info.stopped) return localStatus('stopped', 'This computer');
      if (mode === 'check' && !info.complete) return info.repair
        ? localStatus('incomplete', 'Restore this dashboard', 'Reconnect your existing data volume. Your tubs keep running.', { repair: true })
        : localStatus('incomplete', 'Finish setting up this computer');
      const result = mode === 'update' ? await node.update() :
        info.complete ? await node.start() : await node.provision(node.record?.name || name, data.device && { ...device(), role: data.localRole || 'node' });
      if (quitting) return;
      let machine = ownMachine();
      if (!machine) {
        check(!data.machines.some(m => m.origin === result.origin), 'This address is already in Fleet.');
        machine = { name: result.name, id: randomUUID(), origin: result.origin, here: true, owned: true, preferences: { ...data.defaults } };
        // Save the device we just provisioned. A virtualized engine may
        // still be forwarding its first authenticated status request.
        if (!info.owned && result.desktop) {
          machine.setupStep = 2;
          if (data.device) {
            const { icon, color } = device();
            machine.profile = { icon, color };
            machine.role = data.localRole || 'node';
          }
        }
        data.machines.unshift(machine);
        persist();
      }
      check(machine.origin === result.origin, 'The local dashboard address changed.');
      monitorLocal(machine);
      if (result.desktop && !data.signedOutHere) {
        const cookies = await session.fromPartition('persist:machine-' + machine.id).cookies.get({
          url: machine.origin, name: 'tubd_session',
        });
        if (!cookies.some(c => c.hostOnly && c.httpOnly && c.path === '/')) await localSession(machine);
      }
      computer = { stage: 'running', id: machine.id, desktop: result.desktop, update: node.updateAvailable,
        ...(quick ? { finishing: true } : {}) };
      if (quick) background({ computer, desktopMode });
      await fleet.inspect({ ...machine }, true);
      // The VM can close the initial HTTP connection while bringing up
      // forwarding. Repeat only the status read, never setup or a change.
      for (const ms of [300, 900]) {
        if (quitting || computer?.stage !== 'running' || fleet.row(machine.id).status !== 'Offline') break;
        await delay(ms);
        if (!quitting && computer?.stage === 'running') await fleet.inspect({ ...machine }, true);
      }
      if (result.desktop && !data.signedOutHere && fleet.row(machine.id).status === 'Sign in') {
        await localSession(machine);
        await fleet.inspect({ ...machine }, true);
      }
      if (pendingLink && machine.owned && result.desktop && !data.signedOutHere) await linkHere();
      if (quick) {
        quick = undefined;
        // The remaining first-run steps are optional and stay in Settings.
        // If this fails, the dashboard's own guide opens instead.
        await fleet.direct(machine, 'onboarding', post({}), 10000).then(() => fleet.inspect({ ...machine }, true)).catch(() => {});
        delete computer.finishing;
      }
      background({ computer, machines: fleet.view(), desktopMode });
    })().catch(error => {
      const here = ownMachine();
      if (here) fleet.live.set(here.id, { status: 'Offline' });
      const restoreEngine = !!node.managed && error.docker === 'missing';
      localStatus('error', restoreEngine ? 'Restore Docker tools' : error.docker ? 'Docker is unavailable' : 'Couldn’t start Tubs',
        error instanceof Notice ? error.message : 'Check your local Docker engine and try again.', { restoreEngine });
      // A user who opens Docker after Desktop shouldn't need a second click.
      if (!quitting && !restoreEngine && mode !== 'start')
        retryHere = setTimeout(() => ensureHere(), mode === 'update' ? 3500 : 12000);
    }).finally(() => { hereTask = undefined; });
    return hereTask;
  }
  win.on('closed', () => clearTimeout(retryHere));
  // Someone who signed in before Desktop had full control is told once.
  const newControl = () => !!account && !paused && !data.knowsControl;
  function fleetSnapshot() {
    return { machines: fleet.view(), account: account?.label, remote: !!account && !paused,
      remembered, unavailable, expired, restoring, keychainPaused: vault.keychainPaused, preferences: data.defaults,
      newControl: newControl(), ...syncState() };
  }
  function pushFleet() {
    if (quitting) return;
    background(fleetSnapshot());
    live.sync();
    closeLost();
  }
  // The open dashboard belongs to a machine this account no longer controls.
  function closeLost() {
    const { state: shown } = dashboard;
    if (!shown || !dashboard.gateway) return;
    const row = fleet.view().find(m => m.id === shown.id);
    if (row?.gateway || account && !paused && (unavailable || row?.remoteStatus === 'online')) return;
    // Nothing in it can be saved any more, so there is nothing to ask.
    dashboard.end();
  }
  function forgetAccount(lost = false) {
    expired = lost;
    if (pendingLink?.source === 'connect') {
      pendingLink = undefined;
      if (computer) delete computer.linkError;
    }
    // Only a verified re-login as the same person can continue a lost
    // session. Explicit Sign out always drops this in-memory hint too.
    expiredSync = expired && account ? { subject: account.subject, paused, saved: sync?.saved } : undefined;
    lifetime?.abort();
    fleet.clearRemote();
    account = sync = undefined;
    paused = unavailable = remembered = false;
    vault.forget();
    vault.retryKeychain();
    gateways.forget();
    closeLost();
  }
  function useAccount(owner) {
    account = owner;
    expired = restoring = unavailable = false;
    if (!owner.refreshToken || !owner.clientId) return;
    const controller = lifetime = new AbortController();
    const current = () => account === owner && !controller.signal.aborted;
    // Keep one account object for the lifetime of this login. It is never
    // returned over IPC. Rotation must preserve Fleet and sync state.
    Object.defineProperty(owner, 'authorize', { value: async rejected => {
      const save = () => {
        if (current()) remembered = vault.save(owner, paused, sync?.saved);
      };
      try {
        const token = await vault.token(owner, { signal: controller.signal, rejected, save });
        check(current() && !quitting, 'The account changed.');
        return token;
      } catch (error) {
        if (current() && error instanceof SessionExpired) {
          forgetAccount(true);
          pushFleet();
        }
        throw error;
      }
    } });
  }
  function saveDefaults(p) {
    data.defaults = defaults(p);
    persist();
  }
  function syncState() {
    const session = sync ?? leaderSync;
    return { syncing: session?.phase ?? (expiredSync?.saved ? 'expired' : undefined),
      leaderSync: leaderSync ? data.directDefaults?.id : undefined,
      cloud: session?.snapshot };
  }
  function forgetLeaderSync() {
    leaderSync = undefined;
    if (!data.directDefaults) return;
    delete data.directDefaults;
    persist();
  }
  function syncLeader(target, saved) {
    const { id, group } = target;
    const checkpoint = state => {
      data.directDefaults = { id, group, base: state.base };
      persist();
    };
    const current = () => !quitting && leaderSync === session && !sync &&
      data.machines.some(row => row.id === id && (!row.owned || desktopMode === 'full'));
    const session = leaderDefaults(fleet, target, {
      current, checkpoint, read: () => data.defaults, apply: saveDefaults,
    }, saved);
    leaderSync = session;
    if (!saved) checkpoint(session.saved);
  }
  function enableSync(saved) {
    forgetLeaderSync();
    const owner = account;
    const session = new DefaultsSync(owner, client, servicesUrl, {
      current: () => !quitting && session === sync && account === owner,
      read: () => data.defaults,
      apply: saveDefaults,
      checkpoint: state => { remembered = vault.save(owner, paused, state); },
    }, saved);
    sync = session;
    if (!saved) remembered = vault.save(owner, paused, session.saved);
  }
  function checkDefaults(force = false) {
    const session = sync ?? leaderSync;
    if (!session || session.phase === 'blocked' || (!force && Date.now() < session.next)) return;
    if (force) session.phase = 'checking';
    void session.update().then(() => {
      if (sync !== session && leaderSync !== session) return;
      if (session.phase === 'expired') forgetAccount(true);
      pushFleet();
    });
  }
  async function loadAccount() {
    if (restored || account || resuming || vault.keychainPaused) return;
    const controller = resuming = new AbortController();
    try {
      const saved = await vault.resume(controller.signal);
      if (controller.signal.aborted || account || quitting) return;
      restored = true;
      restoring = false;
      unavailable = false;
      if (!saved) {
        expiredSync = vault.expired;
        vault.expired = undefined;
        expired = !!expiredSync;
        pushFleet();
        return;
      }
      useAccount(saved.account);
      remembered = !vault.saved?.dirty;
      paused = saved.paused;
      if (client && saved.defaultsSync) {
        try { enableSync(saved.defaultsSync); checkDefaults(); }
        catch { /* A corrupted sync checkpoint must not block Fleet access. */ }
      }
      pushFleet();
      if (!paused) void refreshRemote();
    } catch {
      // Offline at startup. The next wake or scheduled read can try again.
      if (!controller.signal.aborted && !account && !quitting) {
        unavailable = true;
        pushFleet();
      }
    } finally {
      if (resuming === controller) resuming = undefined;
    }
  }
  async function refreshRemote(explicit = false) {
    const current = account;
    if (!current || paused) return;
    try {
      const list = await fleet.discover(current);
      if (current !== account || paused) return;
      unavailable = false;
      return list;
    } catch (error) {
      if (current !== account || paused || quitting) return;
      if (error instanceof FleetSessionExpired) forgetAccount(true);
      else unavailable = true;
      if (explicit) throw error;
    } finally {
      if (!quitting) pushFleet();
    }
  }
  // A connection that drops is often the first sign that a machine went away
  // or was turned off. Ask Connect now rather than at the next regular look,
  // and once more for a machine that is still telling it.
  let cut;
  function cutOff() {
    clearTimeout(cut);
    cut = setTimeout(() => {
      if (!quitting) void refreshRemote();
      cut = setTimeout(() => { if (!quitting) void refreshRemote(); }, 2500);
    }, 400);
  }
  function refresh(force = false) {
    if (!restore && !quitting && (force || Date.now() - lastRefresh > 3000)) {
      lastRefresh = Date.now();
      void loadAccount();
      if (account && !remembered && !vault.keychainPaused && vault.available()) {
        remembered = vault.save(account, paused, sync?.saved);
        if (remembered || vault.keychainPaused) pushFleet();
      }
      // Pausing Remote Dashboard only pauses directory discovery. Keep
      // the owner's login valid even if defaults sync is also switched off.
      if (paused && account?.authorize) {
        const current = account;
        void current.authorize().catch(() => { /* Retry on the next wake or refresh. */ });
      }
      const listing = (!dashboard.state || dashboard.parked === 'workspace') && !ssh.session && !pair.pending;
      void refreshRemote().then(async () => {
        if (!listing || !seen() || !account || paused || quitting) return;
        await fleet.refreshConnected();
        pushFleet();
      }).catch(() => {});
      checkDefaults();
      if (node && computer?.stage === 'stopped' && !hereTask && busy !== 'stopHere')
        void node.running().then(running => { if (running && computer?.stage === 'stopped') void ensureHere(); }, () => {});
      void fleet.refreshDirect(listing).then(async () => {
        const active = computer;
        if (node && active?.stage === 'running' && active.desktop && fleet.row(active.id).status === 'Sign in') {
          const methods = await node.methods().catch(() => null);
          if (methods && !methods.desktop && computer === active) {
            computer = { ...active, desktop: false };
            background({ computer });
          }
        }
        const saved = data.directDefaults;
        if (saved && !sync && !leaderSync && !restoring && !expiredSync?.saved &&
            fleet.view().some(m => m.id === saved.id && m.leader?.group === saved.group)) {
          try { syncLeader(saved, saved); checkDefaults(); }
          catch { forgetLeaderSync(); }
        }
        pushFleet();
      }).catch(() => {});
    }
  }
  let checkedRoutes = 0;
  const wake = () => {
    if (Date.now() - checkedRoutes > 20000) {
      checkedRoutes = Date.now();
      void gateways.wake();
    }
    refresh();
  };
  // Another network, or a night's sleep: check every way in, then show the
  // open screen before anything else.
  const resumed = () => {
    checkedRoutes = Date.now();
    void gateways.wake().then(() => { if (!quitting) live.wake(); });
    refresh(true);
  };
  win.on('focus', wake);
  powerMonitor.on('resume', resumed);
  const refreshTimer = setInterval(() => {
    if (win.isVisible() && !win.isMinimized() || Date.now() - lastRefresh >= 60000) refresh();
  }, 15000);
  win.on('closed', () => {
    clearInterval(refreshTimer);
    lifetime?.abort();
    powerMonitor.off('resume', resumed);
    resuming?.abort();
  });
  const nearby = new Nearby(() => {
    background({ hints: nearby.view() });
    updateOffer();
  });
  const offer = new PairOffer(win, nearby, (key, id) => {
    if (!win.isDestroyed()) win.webContents.send('choose', key, id);
  });
  function updateOffer() {
    offer.update(!!(quitting || busy || configuring || dashboard.parked === 'sheet' || ssh.session || pair.pending || development.review ||
      !win.isFocused() || Date.now() < quietUntil));
  }
  function listenNearby() {
    stopWatching?.();
    clearInterval(expiry);
    if (!watchNearby || data.ignoreNearby) return nearby.clear();
    stopWatching = watchNearby(hint => nearby.offer(hint));
    expiry = setInterval(() => {
      nearby.expire();
      if (!offer.keys.length) updateOffer();
    }, 1000);
  }
  win.on('focus', updateOffer);
  win.on('closed', () => {
    stopWatching?.();
    clearInterval(expiry);
  });
  let restore = true;
  let setupCheck, retrySetup, engineTask;
  function cancelSetupCheck() {
    clearTimeout(retrySetup);
    setupCheck?.abort();
    setupCheck = undefined;
  }
  win.on('closed', cancelSetupCheck);
  function saveMode(mode) {
    data.desktopMode = mode;
    if (mode === 'remote' && data.machines.some(m => m.owned && m.id === data.directDefaults?.id)) leaderSync = undefined;
    if (mode === 'remote' && data.machines.some(m => m.owned && m.id === data.selectedId)) delete data.selectedId;
    persist();
    desktopMode = mode;
    fleet.remoteOnly = mode === 'remote';
    configuring = false;
    cancelSetupCheck();
  }
  // Only inspect Docker after choosing Full Tubs. A late answer cannot take
  // over the window if the user goes back or changes to Remote control.
  async function previewLocal(mode = 'check') {
    if (desktopMode === 'full' && (hereTask || computer?.stage === 'running')) return;
    cancelSetupCheck();
    clearTimeout(retryHere);
    const controller = setupCheck = new AbortController();
    const { signal } = controller;
    loadLocal();
    const local = node;
    if (!local) return;
    const report = (title, description, percent) => {
      if (!signal.aborted && !quitting) localStatus('installing', title, description, { percent });
    };
    if (mode !== 'retry') localStatus('checking', 'Checking Docker…');
    try {
      // Publish the action's initial state before even a synchronous
      // local check can send the completion event over IPC.
      await nextTurn();
      // A cancelled download cleans up before the next attempt. A guest
      // already booting may finish without moving the user to another page.
      if (engineTask) await engineTask.catch(() => {});
      signal.throwIfAborted();
      if (mode === 'install') {
        report('Setting up Docker', 'Preparing this computer…');
        engineTask = local.setupEngine({ signal, report });
        try { await engineTask; } finally { engineTask = undefined; }
      }
      const info = await local.check({ preview: true, signal, report });
      if (signal.aborted || quitting) return;
      const offer = !info.existing && !info.owned && local.dockerDesktop && mode !== 'use'
        ? dockerOffer(local, 'desktop') : undefined;
      if (offer) localStatus('offer', 'Set up Docker', offer.description, { offer });
      else if (!info.owned) localStatus('available', 'This computer', undefined, {
        existing: info.existing, managed: !!local.managed,
      });
      else if (info.complete) localStatus(info.stopped ? 'stopped' : 'resume', 'This computer');
      else localStatus('incomplete', info.repair ? 'Restore this dashboard' : 'Finish setting up this computer',
        undefined, { repair: info.repair });
      if (quick) await advance();
    } catch (error) {
      if (signal.aborted || quitting) return;
      const failed = mode === 'install' || computer?.stage === 'installing';
      const offer = dockerOffer(local, failed ? 'retry' : error.docker);
      const message = error instanceof Notice ? error.message : 'Check your local Docker engine and try again.';
      if (offer) {
        if (mode !== 'retry' || computer.stage !== 'offer') localStatus('offer',
          failed ? 'Docker needs another try' : 'Full Tubs', failed ? message : offer.description, { offer, failed });
        // No engine yet. The automatic path installs one. A failed attempt
        // is shown instead, so it never downloads in a loop.
        if (quick && !failed) return await advance();
      } else if (mode !== 'retry' || computer.description !== message) localStatus('error',
        'Docker is unavailable', message, error.docker ? { help: dockerHelp(local, error.docker) } : {});
      if (!failed && !local.managed) retrySetup = setTimeout(() => void previewLocal('retry'), 10000);
    }
  }
  // Make the setup choices that have a sensible answer: use a Docker that
  // already runs, otherwise install one. Every machine that runs Tubs may lead
  // the fleet, and the fleet picks the one that does. Anything else stops here
  // and is shown.
  async function advance() {
    const { stage, offer, existing } = computer;
    if (stage === 'offer') return void previewLocal(offer.existing ? 'use' : 'install');
    if (existing || !['available', 'incomplete', 'resume', 'stopped'].includes(stage)) return;
    const source = quick.source === 'connect' && account && !paused ? 'connect' : 'local';
    await actions.desktopSetup({ action: 'full', automatic: true, source, remote: quick.remote, syncDefaults: source === 'connect',
      role: 'leader' });
    background({ computer, desktopMode });
  }
  const actions = {
    // A native screen. Moving to one never touches the open dashboard.
    watch({ slot, id, query, range }) {
      if (slot === 'fleet') live.watchFleet(range);
      else live.watch({ slot, id, query });
    },
    // Where to continue next time: the whole fleet or one machine, and the page.
    remember({ id, page, name }) {
      check(['overview', 'tubs', 'settings', 'app', 'fleet'].includes(page));
      if (id !== 'fleet') fleet.row(id);
      check(page !== 'app' || id !== 'fleet' && /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(name));
      const last = { id, page, ...(page === 'app' ? { name } : {}) };
      if (JSON.stringify(last) === JSON.stringify(data.lastView)) return;
      data.lastView = last;
      persist();
    },
    shared(scope) {
      return readShared(fleet, scope);
    },
    changeShared(input) {
      return changeShared(fleet, input);
    },
    async chooseLeader(id) {
      check(account && !paused, 'Sign in to Shebang Connect to choose a leader.');
      await fleet.chooseLeader(id);
      await refreshRemote(true);
    },
    // The switcher is drawn by Desktop, over the page of the open machine. A
    // still picture of that page stays behind it.
    async peek(open) {
      return dashboard.freeze(open === true);
    },
    section({ id, key }) {
      const row = fleet.row(id);
      check(row.origin && ['tubs', 'settings', 'mesh', 'cdn'].includes(key));
      // Coming back to the page that is already open keeps what was started there.
      const back = dashboard.parked && dashboard.state?.id === id && dashboard.state.navigation?.current === key;
      if (dashboard.navigate(id, back ? 'resume' : key)) return true;
      return actions.dashboard(id, '/#/' + { tubs: 'tubs', settings: 'settings', mesh: 'mesh', cdn: 'settings' }[key]);
    },
    async openLink({ id, url }) {
      check(live.allows(id, url), 'This address is no longer listed.');
      await open(url);
    },
    async read() {
      if (!restore) return;
      restore = false;
      listenNearby();
      if (node) void ensureHere();
      refresh(true);
    },
    async desktopSetup({ action, name, separate, device: input, address, role, source, syncDefaults, remote, automatic }) {
      check(localServer && !pair.pending && !development.review && !startingHere, 'Wait for setup to finish.');
      if (action === 'open') {
        configuring = true;
        return;
      }
      if (action === 'retry-link') {
        check(pendingLink && !hereTask);
        await linkHere();
        return;
      }
      check(configuring);
      if (action === 'quick') {
        quick = { source, remote: remote === true };
        if (!data.device) {
          data.device = deviceProfile(device());
          persist();
        }
        void previewLocal();
        return;
      }
      if (!automatic && ['check', 'back', 'cancel', 'remote', 'existing', 'full'].includes(action)) quick = undefined;
      if (action === 'device') {
        data.device = deviceProfile(input);
        persist();
        return;
      }
      if (action === 'install' || action === 'use') {
        check(node && computer?.stage === 'offer' && computer.offer && setupCheck && !engineTask);
        if (action === 'use') check(computer.offer.existing);
        void previewLocal(action);
        return;
      }
      if (action === 'guide' || action === 'start') {
        check(node && computer?.stage === 'error');
        await helpWithDocker(action, computer.help, open, path => shell.openPath(path));
        if (action === 'start') void previewLocal('retry');
        return;
      }
      if (action === 'leaders') {
        check(account && !paused, 'Sign in to find your machines.');
        await refreshRemote(true);
        return;
      }
      if (action === 'invite') {
        const message = 'Paste the complete private invitation from your Tub leader.';
        let url;
        try { url = new URL(address); } catch { throw new Notice(message); }
        check(typeof address === 'string' && address.length <= 512 && url.origin.length <= 300 && url.protocol === 'https:' &&
          !/^(?:localhost(?:\.|$)|127\.|0\.|169\.254\.|::1?$|fe80:|::ffff:)/i.test(url.hostname.replace(/^\[|\]$/g, '')) &&
          (url.hostname.includes('.') || url.hostname.startsWith('[')) &&
          url.href === url.origin + '/' + url.hash && /^#tub-leader=[\w-]{43}(?:&standby=1)?$/.test(url.hash), message);
        invitation = url.href;
        return { host: url.host, standby: url.hash.endsWith('&standby=1') };
      }
      if (action === 'check') {
        void previewLocal();
        return;
      }
      if (action === 'back' || action === 'cancel') {
        invitation = undefined;
        cancelSetupCheck();
        if (action === 'cancel') {
          check(desktopMode);
          configuring = false;
        }
        if (desktopMode !== 'full') computer = node = undefined;
        else if (['resume', 'checking', 'offer', 'installing'].includes(computer?.stage)) void ensureHere();
        return;
      }
      check(!hereTask, 'Wait for the current check to finish.');
      if (action === 'remote') {
        if (dashboard.state && dashboard.state.id === ownMachine()?.id && !await dashboard.leave()) return false;
        clearTimeout(retryHere);
        pendingLink = invitation = undefined;
        saveMode('remote');
        computer = node = undefined;
        return true;
      }
      check(node && computer);
      if (action === 'existing') {
        const opened = await actions.useExisting();
        if (opened) saveMode('full');
        return opened;
      }
      check(action === 'full');
      if (computer.stage === 'running') {
        saveMode('full');
        return true;
      }
      check(['available', 'incomplete', 'resume', 'stopped'].includes(computer.stage));
      check(!computer.existing || separate === true, 'Choose whether to open the existing Tubs or create a separate instance.');
      // Profiles created before the device step can switch from Remote
      // control to Full Tubs without first visiting Edit device.
      if (!data.device && desktopMode) data.device = deviceProfile(device());
      const selectedName = node.record?.name || machineName(data.device?.name ?? name);
      if (computer.stage === 'available') {
        check(data.device && ['leader', 'node'].includes(role) && ['connect', 'local', 'direct'].includes(source),
          'Choose a device name and role first.');
        if (source === 'connect') check(account && !paused, 'Sign in to Connect first.');
        if (source === 'direct') check(invitation && (role === 'node' || invitation.endsWith('&standby=1')),
          'Use a backup leader invitation or choose Node.');
        data.localRole = role;
        pendingLink = source === 'local' ? undefined : { source, role, remote: remote === true, syncDefaults: syncDefaults === true, account: source === 'connect' ? account : undefined, invitation };
        invitation = undefined;
      }
      saveMode('full');
      actions.startHere(selectedName);
      return true;
    },
    checkHere() {
      check(node && desktopMode === 'full');
      void ensureHere();
    },
    startHere(name) {
      check(node && desktopMode === 'full' && !hereTask && !pair.pending && computer.stage !== 'running');
      startingHere = true;
      localStatus('starting', 'Starting Tubs', 'Checking Docker…');
      void ensureHere('start', name).finally(() => { startingHere = false; });
    },
    async useExisting() {
      check(node && computer?.existing && (await node.check()).existing === computer.existing);
      let row = data.machines.find(m => m.origin === computer.existing);
      if (!row) {
        const id = fleet.attach(computer.existing);
        row = data.machines.find(m => m.id === id);
      }
      row.here = true;
      data.machines.splice(data.machines.indexOf(row), 1);
      data.machines.unshift(row);
      persist();
      return actions.dashboard(row.id);
    },
    async resumeHere(full) {
      const machine = ownMachine();
      check(machine && computer?.stage === 'running' && computer.desktop);
      const methods = await node.methods();
      if (methods.desktop) await localSession(machine);
      else computer = { ...computer, desktop: false };
      await fleet.inspect({ ...machine }, true);
      if (!full && computer.desktop && !welcomePath(machine)) return 'native';
      return actions.dashboard(machine.id, welcomePath(machine) || '/');
    },
    async updateHere() {
      check(node?.updateAvailable && !hereTask && !pair.pending && (!dashboard.state || dashboard.parked) && computer?.stage === 'running');
      if (!await confirm('Update this dashboard?', 'Desktop will build the included version, then restart the dashboard. Your tubs keep running.', 'Update')) return;
      if (dashboard.state?.id === computer.id && !await dashboard.leave()) return;
      startingHere = true;
      localStatus('starting', 'Checking Docker', 'Preparing the dashboard update…');
      void ensureHere('update').finally(() => { startingHere = false; });
    },
    async stopHere() {
      check(node && !hereTask && !pair.pending && (!dashboard.state || dashboard.parked) && computer?.stage === 'running');
      if (!(await confirm('Stop the local dashboard?', 'Connect and the dashboard will stop. Your tubs will keep running.', 'Stop dashboard'))) return;
      if (dashboard.state?.id === computer.id && !await dashboard.leave()) return;
      await node.stop();
      fleet.live.set(ownMachine().id, { status: 'Offline' });
      localStatus('stopped', 'This computer');
    },
    refresh() {
      refresh(true);
    },
    save({ preferences, original }) {
      // A remote edit may arrive while the user still has an unsaved
      // form. Preserve both choices so the user can resolve the difference.
      const stale = (sync || leaderSync) && JSON.stringify(defaults(original)) !== JSON.stringify(data.defaults);
      saveDefaults(preferences);
      if (stale) {
        if (sync) {
          sync.base = undefined;
          remembered = vault.save(account, paused, sync.saved);
        } else {
          leaderSync.base = undefined;
          leaderSync.checkpoint(leaderSync.saved);
        }
      }
      checkDefaults(true);
    },
    async retryKeychain() {
      check(vault.keychainPaused && !resuming);
      vault.retryKeychain();
      if (account) remembered = vault.save(account, paused, sync?.saved);
      else await loadAccount();
    },
    async signIn() {
      check(!account && !pair.pending);
      const wasRestoring = restoring;
      resuming?.abort();
      restored = true;
      restoring = false;
      unavailable = false;
      const { signal } = job;
      let signedIn;
      try {
        signedIn = await signIn(open, signal, issuer);
      } finally {
        if (wasRestoring && (!signedIn || signal.aborted)) {
          restored = false;
          restoring = true;
          void loadAccount();
        }
      }
      if (!signal.aborted) {
        vault.retryKeychain();
        // The sign-in page has just said it.
        if (!data.knowsControl) { data.knowsControl = true; persist(); }
        useAccount(signedIn);
        const resume = expiredSync?.subject === signedIn.subject ? expiredSync : undefined;
        expiredSync = undefined;
        unavailable = false;
        paused = !!resume?.paused;
        if (resume?.saved && client) enableSync(resume.saved);
        remembered = vault.save(account, paused, sync?.saved);
        refresh(true);
        if (!quitting && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.show();
        }
      }
    },
    signOut() {
      check(!pair.pending);
      forgetAccount();
    },
    async sync({ action, revision, machine }) {
      if (action === 'off') {
        forgetLeaderSync();
        expiredSync = sync = undefined;
        if (account) remembered = vault.save(account, paused);
        return;
      }
      if (action === 'get' && machine) {
        check(!sync && !leaderSync && !expiredSync?.saved && !restoring);
        const row = fleet.row(machine);
        check(row.direct && row.leader?.group, 'Open the leader and sign in to sync.');
        syncLeader({ id: row.id, group: row.leader.group });
      }
      if (leaderSync && !sync) {
        const session = leaderSync;
        if (action === 'delete' && !(await confirm('Delete the fleet copy?', 'Your local choices stay saved on each computer.', 'Delete'))) return;
        await session.update(action, revision);
        if (session === leaderSync && action === 'delete' && session.phase === 'removed') forgetLeaderSync();
        return;
      }
      check(account && client, 'Sync is unavailable. You can still save locally.');
      if (action === 'get' && !sync) enableSync();
      const session = sync;
      check(session);
      if (action === 'delete' &&
          !(await confirm('Delete cloud defaults?', 'This also turns off sync here. Local choices stay on each computer.', 'Delete')))
        return;
      await session.update(action, revision);
      if (sync === session && session.phase === 'expired') { forgetAccount(true); return; }
      if (action === 'delete' && sync === session && session.phase === 'removed') {
        sync = undefined;
        remembered = vault.save(account, paused);
      }
    },
    nearbyMode(enabled) {
      check(typeof enabled === 'boolean' && watchNearby);
      data.ignoreNearby = !enabled;
      persist();
      listenNearby();
    },
    park(hidden) {
      check((typeof hidden === 'boolean' || hidden === 'workspace') && !pair.pending);
      if (dashboard.state && !dashboard.parked && hidden) fleet.invalidateList(dashboard.state.id);
      dashboard.park(hidden === true ? 'sheet' : hidden);
    },
    navigate({ id, key }) {
      check(!pair.pending && !development.review && dashboard.navigate(id, key),
        'This page is no longer available. Reopen the machine in Fleet.');
    },
    expandRail(expanded) {
      check(typeof expanded === 'boolean');
      dashboard.expanded = expanded;
      dashboard.layout();
    },
    async pairHint(key) {
      const hint = nearby.candidate(key);
      await pair.start({ source: 'website', mode: 'local' }, { ...data.defaults }, account, servicesUrl, hint);
      nearby.mute([key]);
      if (dashboard.state && !dashboard.parked) fleet.invalidateList(dashboard.state.id);
      dashboard.park('sheet');
    },
    begin({ source, mode, preferences }) {
      // Use exactly the four choices visible at the time of the click.
      return pair.start({ source, mode }, defaults(preferences), account, servicesUrl);
    },
    match({ method, value }) {
      return pair.match(method, value);
    },
    copy(which) {
      pair.copySecret(which);
    },
    async cancel() {
      if (busy === 'signIn') job.abort();
      await pair.cancel();
      clearClipboard();
    },
    async finish(input) {
      const ticket = input.scope ? await approval(account, portalUrl, input.scope, null, true, input.role) : undefined;
      const machine = await pair.finish(input, ticket);
      clearClipboard();
      const id = fleet.add(machine);
      if (machine.remoteId && !paused) {
        void refreshRemote();
        setTimeout(() => { if (!quitting) void refreshRemote(); }, 1800).unref();
      }
      return id;
    },
    discover() {
      check(account);
      if (paused) remembered = vault.save(account, false, sync?.saved);
      paused = false;
      return refreshRemote(true);
    },
    disconnect() {
      check(account);
      paused = true;
      unavailable = false;
      fleet.clearRemote();
      gateways.forget();
      closeLost();
      remembered = vault.save(account, true, sync?.saved);
    },
    portal() {
      return open(portalUrl + '/');
    },
    knowControl() {
      data.knowsControl = true;
      persist();
    },
    attach({ origin, id, leader }) {
      return fleet.attach(origin, id, leader === true);
    },
    copyForward({ host, user, port }) {
      const target = sshTarget({ host, user, port });
      // Validate each shell token, then copy text only. Never initiate a
      // connection or reuse the credential from the pairing session.
      const option = target.port === '22' ? '' : '-p ' + target.port + ' ';
      clipboard.writeText('ssh -N ' + option + '-L 127.0.0.1:7070:127.0.0.1:7070 ' + target.user + '@' + target.host);
    },
    async local() {
      check(!pair.pending || pair.pending.source === 'website');
      const link = clipboard.readText().trim();
      check(
        /^http:\/\/127\.0\.0\.1:\d{1,5}\/_setup#[\w-]{43}$/.test(link),
        'Copy the complete private setup link printed by the installer after forwarding the port.',
      );
      await open(link);
      await pair.cancel();
      if (clipboard.readText().trim() === link) clipboard.clear();
    },
    async fleetAccess({ id, scope, agree, terms, confirmed, role }) {
      const row = fleet.row(id);
      check(row.origin?.startsWith('http:') && !pair.pending,
        'Open the private dashboard as its owner to change Connect.');
      const read = () => fleet.direct(row, 'connect');
      let status = await read();
      const expose = () => ({ role: ['leader', 'node'].includes(status.role) ? status.role : undefined,
        capable: status.leaderAvailable === true, connected: !!status.connected, managed: !!status.enabled, online: !!status.online,
        full: status.full === true,
        agreed: !!status.agreed, retiring: !!status.retiring,
        otherAccount: !!(account && (status.connected || status.bound) && status.subject && status.subject !== account.subject),
        linkedAs: status.connected && account && status.subject === account.subject ? account.label : undefined });
      if (!scope) return expose();
      check(['show', 'manage', 'hide', 'revoke'].includes(scope));
      await fleet.probe(row);
      fleet.checkIdentity(row);
      if (scope === 'hide' || scope === 'revoke') {
        check(confirmed === true, 'Confirm the affected machine first.');
        if (row.gateway) {
          // This cuts the very connection it is asked over. Connect tells
          // whether it worked, and only to the account that asked.
          const asked = account?.subject;
          await fleet.direct(row, 'connect', post({ scope }), 16000).catch(error => { if (!(error instanceof Unreachable)) throw error; });
          let left;
          for (const ms of [0, 600, 1500, 3000]) {
            await delay(ms);
            const list = await refreshRemote(true).catch(() => undefined);
            if (account?.subject !== asked) break;
            if (!list) continue;
            left = list.get(row.remoteId);
            if (!left) return { ended: 'hide', name: row.name };
            if (scope === 'revoke' && left.remoteStatus === 'disabled') return { ended: 'revoke', name: row.name };
          }
          throw new Notice(left?.remoteStatus === 'disabled' ? 'Remote control is off, but ' + row.name + ' hasn’t left Fleet yet. Remove it from ' + row.name + ' itself.'
            : 'Couldn’t confirm the change for ' + row.name + '. Check its status in Machines.');
        }
        status = await fleet.direct(row, 'connect', post({ scope }), 16000);
        if (scope === 'hide') {
          void refreshRemote();
          return { ended: 'hide', name: row.name, retiring: !!status.retiring };
        }
      } else {
        check(account && !paused, 'Sign in and show your machines in Fleet first.');
        check(scope === 'manage' || !status.enabled);
        if (role !== undefined) check(status.leaderAvailable === true && ['leader', 'node'].includes(role));
        check(!status.connected || status.id, 'Wait for this machine to reconnect to Fleet.');
        check(status.agreed || agree === true, 'Services settings changed. Open Connect again.');
        const ticket = await approval(account, portalUrl, scope, status.subject === account.subject ? status.id ?? null : null, agree === true, role,
          scope === 'manage' && status.viewAvailable === true,
          // Older versions of tubs refuse a field they don't know.
          agree === true && status.terms && /^\d{4}-\d\d-\d\d$/.test(terms) ? terms : undefined);
        status = await fleet.direct(row, 'connect', post(ticket.permission), 20000);
        check(status.id === ticket.id, 'The registered machine changed. Check your Fleet.');
        const saved = data.machines.find(m => m.id === id && m.origin === row.origin);
        if (saved && saved.remoteId && saved.remoteId !== ticket.id) {
          check(!data.machines.some(m => m.id !== id && m.remoteId === ticket.id));
          saved.remoteId = ticket.id;
          fleet.live.delete(id);
          persist();
        }
      }
      await fleet.probe(row);
      await refreshRemote();
      if (scope === 'manage') setTimeout(() => { if (!quitting) void refreshRemote(); }, 1800).unref();
      return expose();
    },
    permissions(id) {
      check(fleet.row(id).origin?.startsWith('http:'), 'Open this machine’s private dashboard to change remote control.');
      return actions.dashboard(id, '/v1/remote-dashboard');
    },
    async sshStart({ id, user, host, port, remember }) {
      check((!dashboard.state || dashboard.parked) && !pair.pending && !ssh.session);
      const row = fleet.row(id);
      const target = sshTarget({ user, host, port });
      const address = user + '@' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
      if (
        !(await confirm(
          'Connect with SSH?',
          address + '\nCheck that this is the intended host for ' + row.name + '.',
          'Connect',
        )) ||
        quitting
      )
        return;
      const saved = data.machines.find((m) => m.id === id);
      if (saved) {
        if (remember) saved.ssh = target;
        else delete saved.ssh;
        persist();
      }
      return ssh.open(target);
    },
    async sshStop() {
      if (ssh.session && !(await confirm('Disconnect SSH?', 'This closes the current host terminal.', 'Disconnect')))
        return false;
      ssh.close();
      return true;
    },
    services(id) {
      return runningServices(fleet, id);
    },
    async service({ id, name, service }) {
      const choices = await runningServices(fleet, id);
      check(
        choices.some((item) => item.name === name && item.service === service),
        'This service is no longer running. Refresh the list.',
      );
      return actions.dashboard(id, '/#/tub/' + name + '/console', service);
    },
    openTub({ id, name }) {
      const row = fleet.row(id);
      check(row.origin && typeof name === 'string' && /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(name), 'This tub can’t be opened from here right now.');
      if (dashboard.navigate(id, 'tubs', name)) return true;
      return actions.dashboard(id, '/#/tub/' + encodeURIComponent(name));
    },
    async dashboard(id, path, service) {
      if (id === ownMachine()?.id && computer?.linkError) { pendingLink = undefined; delete computer.linkError; }
      check(!pair.pending);
      const row = fleet.row(id);
      if (row.owned) {
        check(node && computer?.stage === 'running' && row.origin === node.origin, 'Start this computer in Fleet.');
        const container = node.verify(await node.inspect('container', node.record.container));
        check(container.State.Running, 'Start Docker and open this computer again.');
      }
      // A normal click on the open machine returns to the exact document.
      // An explicit deep link, retry or sign-in still needs a fresh load.
      if (!path && (dashboard.state?.navigation || welcomePath(row)) && dashboard.navigate(id, 'resume')) return true;
      if (row.gateway) {
        // Its page signs in with the key of the address on this computer.
        const [name, value] = gateways.cookie(row.remoteId).split('=');
        await session.fromPartition('persist:machine-' + id).cookies.set({ url: row.origin, name, value, path: '/', httpOnly: true, sameSite: 'strict' });
      }
      if (!await dashboard.show(row, path || welcomePath(row), service)) return false;
      dashboard.gateway = row.gateway;
      data.selectedId = id;
      persist();
      return true;
    },
    async manage({ id, op, name }) {
      if (
        op === 'stop' &&
        !(await confirm(
          'Stop ' + name + '?',
          'On ' + fleet.row(id).name + '. Its data stays in place.',
          'Stop',
        ))
      )
        return;
      const current = account;
      try {
        await fleet.action({ id, op, name });
      } catch (error) {
        if (error instanceof FleetSessionExpired && current === account && !paused) forgetAccount(true);
        throw error;
      } finally {
        live.kick(id);
      }
      return true;
    },
    async remove(id) {
      const row = fleet.row(id);
      check(!row.owned, 'Use Stop dashboard on this computer.');
      if (
        !(await confirm(
          'Remove ' + row.name + '?',
          'This signs Desktop out and clears its dashboard session. The server and its tubs keep running.',
          'Remove',
        ))
      )
        return;
      if (dashboard.state?.id === id && !(await dashboard.leave())) return;
      await fleet.remove(id);
      if (id === data.directDefaults?.id) forgetLeaderSync();
      if (data.selectedId === id || data.lastView?.id === id) {
        delete data.selectedId;
        delete data.lastView;
        persist();
      }
      await session.fromPartition('persist:machine-' + id).clearStorageData();
      development.review = null;
    },
    async project({ action, name }) {
      check(['new', 'open', 'reload'].includes(action));
      const folder = action === 'reload' ? development.project?.summary.folder : await pick();
      if (!folder) return;
      await development.load(action === 'new' ? await createSite(folder, name) : folder);
    },
    async folder() {
      check(development.project);
      check(!(await shell.openPath(development.project.summary.folder)), 'Couldn’t open the project folder.');
    },
    agentBrief() {
      check(development.project && !development.review);
      clipboard.writeText(agentBrief(development.project.summary));
    },
    async preview() {
      await development.reload();
      return preview(development.project);
    },
    async review(id) {
      development.review = null;
      if (id) {
        await development.reload();
        // Whether this adds a tub or updates one has to be known by now.
        const row = fleet.row(id);
        if (!row.tubs) await fleet.inspect(row, true).catch(() => {});
        development.prepare(fleet, id);
      }
    },
    deploy(nonce) {
      // The review on screen named the machine, the files and what they replace.
      return development.deploy(fleet, nonce);
    },
  };

  ipcMain.handle('desktop', async (event, name, value) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame?.url !== entry ||
      !Object.hasOwn(actions, name)
    )
      return;
    if (ssh.session && !['read', 'sshStop', 'expandRail', 'watch', 'remember', 'peek'].includes(name))
      return { error: 'Disconnect SSH first.', state: state() };
    const interrupt = ['read', 'refresh', 'services', 'expandRail', 'watch', 'remember', 'peek', 'shared', 'changeShared', 'openLink', 'manage'].includes(name) || (name === 'cancel' && busy === 'signIn');
    if (busy && !interrupt) return { error: 'Wait for the current action to finish.', state: state() };
    if (!interrupt) {
      busy = name;
      job = new AbortController();
    }
    try {
      const result = await actions[name](value);
      return { state: state(), result };
    } catch (error) {
      return {
        state: state(),
        error:
          error instanceof Notice ? error.message : 'Couldn’t complete this action. Check the connection and try again.',
      };
    } finally {
      if (!interrupt) {
        busy = job = undefined;
        if (['cancel', 'finish', 'pairHint'].includes(name)) quietUntil = Date.now() + 5000;
        updateOffer();
      }
    }
  });
  let readyToClose = false;
  win.on('close', (event) => {
    if (readyToClose) return;
    event.preventDefault();
    if (quitting) return;
    if (startingHere || ['finish', 'deploy'].includes(busy)) {
      dialog.showMessageBox(win, { message: 'Wait for this operation to finish before closing Desktop.' });
      return;
    }
    quitting = true;
    void (async () => {
      const pairing = pair.view();
      const left = (!pairing || !['waiting', 'found', 'paired'].includes(pairing.state) ||
        await confirm('End setup?', 'Closing Desktop ends this pairing. Keep the installer open to continue here.', 'End setup'))
        && (await actions.sshStop()) && (await dashboard.leave());
      if (!left) {
        quitting = false;
        return;
      }
      job?.abort();
      cancelSetupCheck();
      // Let a cancelled download delete its staging files before quitting.
      if (engineTask) await Promise.race([engineTask.catch(() => {}), delay(2000)]);
      clearClipboard();
      await Promise.allSettled([pair.cancel(), gateways.close(true)]);
      // On macOS the native Quit event is still in progress until this
      // handler returns. A nested quit at that point can be ignored.
      setImmediate(() => {
        readyToClose = true;
        app.quit();
      });
    })();
  });
  await win.loadURL(entry);
}
