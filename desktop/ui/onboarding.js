import { deviceIcons, deviceColors, validLook } from './devices.js';

export const setupPages = new Set(['welcome', 'setup-here', 'setup-auto', 'device', 'setup-full', 'setup-remote', 'setup-connect',
  'setup-direct', 'setup-role', 'setup-starting']);

export function lookClass(profile) {
  if (!validLook(profile)) return '';
  return 'look-' + profile.icon + ' tint-' + deviceColors[profile.color].toLowerCase();
}

export function onboarding({ icon, esc, button, primary, submit, logo, scene, terms, choice, state, setup }) {
  const back = button('setup-back', 'Back', 'arrow-left', 'quiet');
  function panel(title, body, allowBack = true) {
    return `<div class="wizard first-setup">
      ${allowBack ? back : ''}
      <section class="panel">${logo}<h1>${title}</h1>${body}</section></div>`;
  }
  const check = (title, text, image = 'circle-check') =>
    `<div class="dependency">${icon(image)}<div><b>${title}</b><small>${text}</small></div></div>`;

  // One question starts everything. Remote control is ready to go.
  function welcome() {
    const picked = state.desktopMode ?? setup.mode ?? 'remote';
    const option = (key, title, text) => `<label class="role-choice panel" data-mode="${key}">
      <input type="radio" name="mode" value="${key}" ${picked === key ? 'checked' : ''}>
      <span class="role-art" aria-hidden="true"><span>${icon(state.device.icon)}</span><i></i><span>${icon(key === 'full' ? 'boxes' : 'server')}</span></span>
      <span class="role-title">${title}${state.desktopMode === key ? '<small>Current</small>' : ''}<span class="role-check">${icon('check')}</span></span>
      <span class="role-hint">${text}</span></label>`;
    return `<div class="welcome">
      <section class="welcome-art panel"><div>${logo}<h1>How will you use Tubs?</h1></div>${scene}</section>
      <form id="choose-mode"><div class="roles" role="radiogroup" aria-label="How will you use Tubs?">
        ${option('remote', 'Remote control', 'Manage apps on your other machines. Build projects here and deploy them there.')}
        ${option('full', 'Full Tubs', 'Manage your other machines and run apps on this computer too. Tubs sets up Docker for you.')}
      </div>
      <div class="welcome-actions">${state.desktopMode ? button('setup-cancel', 'Cancel', '', 'quiet') : '<small>You can change this later.</small>'}${submit('Continue')}</div></form>
    </div>`;
  }
  // Running apps here only needs to know whether to link an account.
  function here() {
    const linked = state.account && state.remote;
    const custom = '<button type="button" class="text-link" data-key="setup-custom">Choose every setting myself</button>';
    if (linked) return panel('Full Tubs', `<form id="start-full">
      ${check('Tubs sets up everything', 'Including Docker, if this computer needs it. This can take a few minutes.', 'boxes')}
      <div class="inset"><label class="tick"><input type="checkbox" name="remote" ${setup.remote === false ? '' : 'checked'}>Allow remote control</label>
        <small>When this is on, anyone signed in as ${esc(state.account)} in Tubs Desktop can use this computer’s dashboard, files and terminals. Shebang Connect can read traffic it relays. By continuing, you agree to the ${terms}.</small></div>
      <div class="actions">${submit('Set up Tubs')}${custom}</div></form>`);
    return panel('Full Tubs', `
      ${check('Tubs sets up everything', 'Including Docker, if this computer needs it. This can take a few minutes.', 'boxes')}
      <div class="choices">${state.keychainPaused && !state.account ?
        choice('retryKeychain', 'Shebang Connect', 'Retry Keychain access to use your saved sign-in', 'connect', 'connect-choice') :
        state.restoring && !state.account ? check('Shebang Connect', 'Checking your sign-in…', 'connect') :
        choice(state.account ? 'setup-show' : 'signIn', 'Shebang Connect', 'Sign in to reach this computer from anywhere', 'connect', 'connect-choice')}</div>
      <div class="actions">${button('start-local', 'Continue without an account', 'arrow-right', 'quiet')}${custom}</div>`);
  }
  // One screen for the whole automatic setup. It only turns into a question
  // when there is something Tubs cannot decide.
  function auto() {
    const pc = state.computer;
    if (!pc) return full();
    if (pc.existing || pc.stage === 'error' && !state.desktopMode || pc.stage === 'offer' && pc.failed) return full();
    if (pc.stage === 'error' || pc.stage === 'running' && pc.linkError) return starting();
    const at = pc.stage === 'running' ? 2 : ['starting', 'available', 'incomplete', 'resume', 'stopped'].includes(pc.stage) ? 1 : 0;
    const steps = [['Docker', 'Runs your apps'], ['Tubs', 'Your private dashboard'],
      setup.source === 'connect' && state.account ? ['Shebang Connect', 'Reach this computer from anywhere'] : ['Finishing up', 'Getting your apps screen ready']];
    const now = pc.stage === 'installing' || pc.stage === 'starting' ? pc.description || pc.title : at === 2 ? 'Almost there…' : 'Checking this computer…';
    return `<div class="wizard first-setup"><section class="panel auto">${logo}<h1>Setting up ${esc(state.device.name)}</h1>
      <ol class="steps">${steps.map(([title, text], i) => `<li class="${i < at ? 'done' : ''}" ${i === at ? 'aria-current="step"' : ''}>
        <span>${icon(i < at ? 'check' : i === at ? 'refresh-cw' : 'circle-dashed')}</span><div><b>${title}</b><small${i === at ? ' role="status"' : ''}>${i === at ? esc(now) : text}</small></div></li>`).join('')}</ol>
      ${pc.stage === 'installing' && Number.isInteger(pc.percent) ? `<div class="engine-progress"><progress aria-label="Docker download" value="${pc.percent}" max="100"></progress><b>${pc.percent}%</b></div>` : ''}
      <small>You can keep using your computer. This window will show your apps when it’s done.</small>
      ${at === 0 ? `<div>${button('setup-back', 'Cancel', '', 'quiet')}</div>` : ''}</section></div>`;
  }

  function device() {
    const profile = state.device;
    const swatches = (name, options) => `<fieldset class="swatches"><legend>${name === 'icon' ? 'Icon' : 'Color'}</legend>
      <div>${Object.entries(options).map(([value, label]) =>
        `<label title="${label}" class="${name === 'color' ? 'tint-' + label.toLowerCase() : ''}">
          <input name="${name}" type="radio" value="${value}" aria-label="${label}" ${profile[name] === value ? 'checked' : ''}>
          <span>${name === 'icon' ? icon(value) : icon('check')}</span></label>`).join('')}</div></fieldset>`;
    return `<div class="welcome device-welcome">
      <section class="welcome-art panel"><div>${logo}<h1>Make it yours</h1></div>${scene}</section>
      <form id="device-profile" class="panel">
        <div class="device-summary"><span id="device-sample" class="device-look ${lookClass(profile)}" aria-hidden="true"></span>
          <label>Device name<input name="name" value="${esc(profile.name)}" maxlength="63" required spellcheck="false" autocapitalize="none" autocomplete="off"></label>
          <small id="machine-name" hidden></small></div>
        <div class="customize">${swatches('icon', deviceIcons)}${swatches('color', deviceColors)}</div>
        <div class="device-actions">${setup.edit ? button('setup-cancel', 'Cancel', '', 'quiet') : button('setup-back', 'Back', '', 'quiet')}${submit('Continue')}</div>
      </form>
    </div>`;
  }

  function full() {
    const pc = state.computer;
    if (!pc || pc.stage === 'checking') return panel('Full Tubs',
      `<div class="making" role="status">${icon('refresh-cw')}Checking Docker…</div>`);
    if (pc.stage === 'offer') {
      const { offer, failed } = pc;
      const label = failed ? 'Try again' : offer.installed ? 'Start Docker' : 'Set up Docker';
      return panel(esc(pc.title), `${failed ? `<p role="alert">${esc(pc.description)}</p>` : check('Docker Engine', esc(pc.description), 'boxes')}
        <div class="actions">
          ${primary('docker-install', label, failed ? 'refresh-cw' : offer.installed ? 'play' : 'download')}
          ${offer.existing ? button('docker-use', 'Use existing Docker', 'arrow-right', 'quiet') :
            offer.size && !failed ? `<small>${esc(offer.size)} MB download</small>` : ''}
        </div>`);
    }
    if (pc.stage === 'installing') {
      const downloading = Number.isInteger(pc.percent);
      return panel(esc(pc.title), `<div class="engine-progress" role="status">
        ${downloading ? `<progress aria-label="Docker download" value="${pc.percent}" max="100"></progress>
          <b>${pc.percent}%</b>` : ''}
        <div class="making">${icon(downloading ? 'shield-check' : 'refresh-cw')}${esc(pc.description)}</div>
      </div>`);
    }
    if (pc.stage === 'error') {
      const help = pc.help;
      return panel(esc(pc.title), `<p>${esc(pc.description)}</p>
        <div class="actions">
          ${help?.start ? primary('docker-start', 'Open Docker Desktop', 'play') : primary('setup-full', 'Check again', 'refresh-cw')}
          ${help?.guide ? button('docker-guide', 'Installation guide', 'arrow-up-right', 'quiet') : ''}
        </div>`);
    }
    if (pc.stage !== 'available') {
      const action = pc.stage === 'running' || pc.stage === 'resume' ? 'Open Tubs' :
        pc.stage === 'stopped' ? 'Start Tubs' : pc.repair ? 'Restore dashboard' : 'Continue setup';
      return panel('Full Tubs', `<p>${pc.stage === 'incomplete' ? esc(pc.title) : 'Use the existing Tubs installation on this computer.'}</p>
        ${primary('setup-resume', action, 'arrow-right')}`);
    }
    const create = `<div class="stack">
      ${check('Docker is ready', pc.managed ? 'Tubs will start Docker for you when needed.' : 'Connected to the Linux engine on this computer.')}
      ${check('Everything else is included', 'Tubs sets up Compose, Git and the server tools at first start.', 'boxes')}
      <div>${primary('setup-connect', 'Continue', 'arrow-right')}</div></div>`;
    if (pc.existing) return panel('Tubs is already here',
      `<p>Open the existing dashboard with its current settings and sign-in.</p>
      ${primary('setup-existing', 'Open existing Tubs', 'arrow-right')}
      <details id="separate-setup" class="separate"><summary>Run a separate instance</summary>${create}</details>`);
    return panel('Ready for Full Tubs', create);
  }

  function connect() {
    const remote = setup.mode === 'remote';
    const switching = state.desktopMode === 'full' && state.hasController;
    const signedIn = state.account && state.remote;
    return panel(remote ? 'Remote control' : 'Connect your fleet', `
      ${remote ? '<p>Sign in once to manage your machines, including files and terminals wherever remote control is on.</p>' : ''}
      ${remote && switching ? '<p>Your local tubs will keep running. Switch back to Full Tubs to manage this computer.</p>' : ''}
      <div class="choices">
        ${state.keychainPaused && !state.account ?
          choice('retryKeychain', 'Shebang Connect', 'Retry Keychain access to use your saved sign-in', 'connect', remote ? 'connect-choice' : '') :
          state.restoring && !state.account ? check('Shebang Connect', 'Checking your sign-in…', 'connect') :
          choice(signedIn ? (remote ? 'setup-fleet' : 'setup-cloud') : state.account ? 'setup-show' : 'signIn',
            'Shebang Connect', signedIn ? 'Use ' + esc(state.account) + ' to find your machines.' :
            state.account ? 'Show your connected machines in Fleet.' :
              remote ? 'Find the machines linked to your account' : 'Sign in to find machines and use Shebang as a backup.',
            'connect', remote ? 'connect-choice' : '')}
        ${choice('setup-direct', remote ? 'Tub leader' : 'Connect to a Tub leader', remote ? 'Enter your leader’s dashboard address' :
          'Join with a private invitation from your leader.', 'network')}
      </div>
      ${remote ? button('setup-later', 'Setup later', 'arrow-right', 'quiet') :
        button('setup-solo', 'Continue without connecting', 'arrow-right', 'quiet')}
    `);
  }

  function direct() {
    const remote = setup.mode === 'remote';
    return panel('Connect to a Tub leader', `<form id="join-leader">
      <label>${remote ? 'Leader dashboard address' : 'Private invitation'}
        <input type="${remote ? 'url' : 'password'}" required name="address" autocomplete="off" maxlength="1024" spellcheck="false"
          placeholder="${remote ? 'https://studio.example.com' : 'Paste the invitation link'}"></label>
      <small>${remote ? 'Sign in on the leader’s dashboard to open it here.' :
        'On your leader, open Settings → Connect → Invite a device. The link works once.'}</small>
      ${submit(remote ? 'Open leader' : 'Continue')}</form>`);
  }

  function role() {
    const cloud = setup.source === 'connect';
    const direct = setup.source === 'direct';
    const current = cloud && state.machines.find(m => m.role === 'leader' && m.remoteId);
    const leader = direct || !!current;
    const fixed = direct && !setup.standby;
    const option = (key, title, text, img) => `<label class="choice role-radio">
      <span class="badge">${icon(img)}</span><span><b>${title}${(key === 'node') === leader ? '<em>Recommended</em>' : ''}</b><small>${text}</small></span>
      <input type="radio" name="role" value="${key}" ${(key === 'node') === leader ? 'checked' : ''}></label>`;
    return panel(fixed ? 'Join this fleet?' : 'This computer’s role', `<form id="setup-create">
      ${direct || current ? `<div class="leader-preview">
        <span><span class="device-look ${lookClass(state.device)}"></span>${esc(state.device.name)}</span>
        <i aria-hidden="true"></i>
        <span>${icon('crown')}${esc(direct ? setup.host : current.name)}</span>
      </div>` : ''}
      ${fixed ? `<input type="hidden" name="role" value="node">${check('Join as a node',
        'Run apps here. Your leader keeps device details and coordinates shared services.', 'server')}` :
        `<div class="choices">
          ${option('leader', leader ? 'Backup leader' : 'Tub leader', leader ? 'Keep a second copy of fleet settings and take over if needed.' :
            'Keep device details and synced preferences here. Share available services.', 'crown')}
          ${option('node', 'Node', 'Run apps here and let a leader handle shared services.', 'server')}
        </div>`}
      ${cloud ? `<small>${esc(state.account)} · Shebang backs up device details and synced preferences under the ${terms}.</small>` : ''}
      ${!state.syncing && (cloud || setup.source === 'direct')
        ? '<label class="tick"><input type="checkbox" name="syncDefaults">Sync my dashboard defaults</label>' : ''}
      <div class="actions">${submit(fixed ? 'Join and start' : 'Start Tubs')}<small>Dashboard starts private.</small></div>
    </form>`);
  }

  function starting() {
    const pc = state.computer;
    if (pc.stage === 'error') return panel(esc(pc.title), `<p>${esc(pc.description)}</p>
      <div class="actions">${primary('checkHere', 'Check again', 'refresh-cw')}${button('change-mode', 'Change mode', 'settings-2')}</div>`, false);
    if (pc.stage === 'running' && pc.linkError) return panel('Tubs is running', `<p>${esc(pc.linkError)}</p>
      <div class="actions">${primary('retry-link', 'Try again', 'refresh-cw')}
      ${button('dashboard', 'Continue locally', 'arrow-right', '', pc.id)}</div>`, false);
    return panel(esc(pc.title || 'Starting Tubs'), `
      <div class="making" role="status">${icon('refresh-cw')}${esc(pc.description || 'Preparing this computer…')}</div>
      ${button('fleet', 'View machines', 'server')}`, false);
  }
  return { welcome, 'setup-here': here, 'setup-auto': auto, device, 'setup-remote': connect, 'setup-connect': connect, 'setup-direct': direct,
    'setup-role': role, 'setup-full': full, 'setup-starting': starting };
}
