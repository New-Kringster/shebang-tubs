// Only the loopback test fixture can offer interactive simulated permissions.
/**
 * @typedef {{ id: string, sudo: boolean, expiresAt: number }} Grant
 * @typedef {{ simulation: true, machine: string, agent: string, fingerprint: string, hadRoot: boolean, review?: Grant & { approveBy: number, step: 'ssh' | 'full' }, grant?: Grant, ended?: 'expired' | 'revoked' }} Preview
 * @param {{ name?: string, hostPreview?: Preview }} inst
 * @param {typeof import('./app.js').h} h
 * @param {(method: string, path: string, body?: unknown) => Promise<any>} api
 */
export function agentHostPanel(inst, h, api) {
  const box = h('section', { class: 'agent-host', 'aria-label': 'Machine access' });
  const preview = location.hostname === '127.0.0.1' && inst.hostPreview?.simulation === true ? inst.hostPreview : undefined;
  const ssh = h('input', { type: 'checkbox', role: 'switch', disabled: !preview, class: 'switch host-ssh' });
  const sudo = h('input', { type: 'checkbox', role: 'switch', disabled: true, class: 'switch host-sudo' });
  const choices = h('div', { class: 'host-choices' },
    h('label', {}, 'Allow SSH access', ssh),
    h('label', {}, 'Allow Passwordless Sudo (Full Access)', sudo));
  const title = h('h3', { class: 'group-head' }, 'Machine access', h('span', { class: 'tag' }, preview ? 'Simulation' : 'Unavailable'));
  if (!preview) {
    box.append(title, choices);
    return box;
  }

  const status = h('div', { role: 'status' });
  const actions = h('div', { class: 'row' });
  const warning = h('div', { class: 'host-warning' });
  const key = h('details', { class: 'host-key' },
    h('summary', {}, preview.agent, ' on ', preview.machine),
    h('span', { class: 'small muted' }, 'SSH fingerprint'),
    h('code', {}, preview.fingerprint));
  box.append(title, key, choices, status, warning, actions);

  const review = h('button', { type: 'button', class: 'btn btn-small host-review', disabled: true,
    onclick: () => send({ op: 'review', fingerprint: preview.fingerprint, ssh: ssh.checked, sudo: sudo.checked }) }, 'Review access');
  /** @param {number} at */
  const time = at => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  let timer = 0;
  /** @param {Preview} state */
  function draw(state) {
    window.clearTimeout(timer);
    const { grant, review: pending, ended, hadRoot } = state;
    const plan = pending ?? grant;
    ssh.checked = !!plan;
    sudo.checked = !!plan?.sudo;
    ssh.disabled = !!pending || ended === 'revoked';
    sudo.disabled = ssh.disabled || !ssh.checked;
    status.replaceChildren();
    warning.replaceChildren();
    actions.replaceChildren();
    key.open = !!pending;
    choices.hidden = !!pending;
    if (hadRoot && pending?.step !== 'full') warning.textContent = 'Root changes and other access may persist.';
    if (ended === 'revoked') {
      status.append(h('strong', { class: 'host-revoked' }, 'Access revoked'));
      return;
    }
    if (!plan) {
      review.disabled = true;
      if (ended) status.textContent = 'Access expired';
      ssh.onchange = () => {
        review.disabled = sudo.disabled = !ssh.checked;
        if (!ssh.checked) sudo.checked = false;
        showSelection();
      };
      const showSelection = () => {
        status.textContent = !ssh.checked ? (ended ? 'Access expired' : '')
          : sudo.checked ? 'Passwordless root · 15 min' : 'Non-admin login · 15 min';
      };
      sudo.onchange = showSelection;
      actions.append(review);
      return;
    }
    const level = pending?.step === 'ssh'
      ? pending.sudo ? 'SSH + Full Access requested' : 'SSH · tubs-agent (non-admin)'
      : pending ? 'Confirm Full Access' : plan.sudo ? 'Full Access' : 'SSH only';
    status.append(h('strong', {}, level), ' · Until ', time(plan.expiresAt));
    if (pending) {
      status.append(h('div', { class: 'small muted' }, 'Verify the key. Approve by ', time(pending.approveBy), '.'));
      if (pending.step === 'full') {
        const accept = h('input', { type: 'checkbox', class: 'host-accept' });
        const confirm = h('button', { type: 'button', class: 'btn btn-small btn-danger host-confirm', disabled: true,
          onclick: () => send({ op: 'confirm-full', id: pending.id, acceptRootRisk: accept.checked }) }, 'Confirm Full Access');
        accept.onchange = () => { confirm.disabled = !accept.checked; };
        warning.append(
          h('strong', {}, 'Unrestricted root'),
          h('p', {}, 'Can read secrets, change or delete anything, and keep access after revocation.'),
          h('label', {}, accept, 'I approve passwordless root.'));
        actions.append(confirm);
      } else {
        actions.append(h('button', { type: 'button', class: 'btn btn-small btn-primary host-approve',
          onclick: () => send({ op: 'approve', id: pending.id }) }, pending.sudo ? 'Review Full Access' : 'Approve SSH'));
      }
      actions.append(h('button', { type: 'button', class: 'btn btn-small host-cancel', onclick: () => send({ op: 'cancel', id: pending.id }) }, 'Cancel'));
    } else if (grant) {
      const revoke = () => send({ op: 'revoke', id: grant.id });
      ssh.onchange = revoke;
      sudo.onchange = () => send({ op: grant.sudo ? 'downgrade' : 'upgrade', id: grant.id });
      actions.append(h('button', { type: 'button', class: 'btn btn-small btn-danger host-revoke', onclick: revoke }, 'Revoke SSH'));
    }
    timer = window.setTimeout(() => {
      if (box.isConnected) refresh();
    }, (pending?.approveBy ?? plan.expiresAt) - Date.now() + 50);
  }
  async function refresh() {
    const inst = await api('GET', '/v1/instance').catch(() => null);
    if (inst?.hostPreview?.fingerprint === preview?.fingerprint) draw(inst.hostPreview);
    else box.replaceChildren(title, 'Reload to check simulated access.');
  }
  /** @param {Record<string, unknown>} body */
  async function send(body) {
    window.clearTimeout(timer);
    box.inert = true;
    try {
      const state = await api('POST', '/v1/mock/agent-host', body);
      if (state.fingerprint !== preview?.fingerprint) throw Error('The agent changed. Reload to check its key.');
      draw(state);
    } catch (err) {
      await refresh();
      status.append(h('p', { role: 'alert' }, err instanceof Error ? err.message : String(err)));
    } finally {
      box.inert = false;
    }
  }
  draw(preview);
  return box;
}
