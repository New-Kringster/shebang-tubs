import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { localUI } from './remote-ui.ts';

type Status = { enabled: boolean; online: boolean; localPort?: number };

export function remotePage(res: ServerResponse, status: Status, name?: string) {
  const { headers, body } = approvalPage(status, name);
  res.writeHead(200, headers);
  res.end(body);
}

export function approvalPage(status: Status, name = 'This machine') {
  const portal = status.localPort ? 'http://dash.localhost:' + status.localPort : 'https://dash.tubs.dev';
  const nonce = randomBytes(18).toString('base64url');
  const { css, header, preview } = localUI();
  const machine = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const route = preview.replace('<b id="remote-name"></b>', () => '<b id="remote-name">' + machine + '</b>');
  const headers = {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; font-src data:; img-src data:; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  };
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark">
  <title>Manual approval · Tubs</title><link rel="icon" href="data:,"><style nonce="${nonce}">${css}</style></head>
  <body class="onboarding"><main><section class="setup-shell setup-admin">${header}
  <form class="setup-page">
    <a class="back" href="/#/fleet/connect">← Back to Connect</a>
    <h1>Manual approval</h1>
    <div class="device-state"><b>${machine}</b>
      <div class="state" data-tone="${status.online ? 'ok' : status.enabled ? 'warn' : 'off'}">${status.online ? 'Remote control on' : status.enabled ? 'Waiting for Connect' : 'Remote control off'}</div>
    </div>
    ${status.enabled ? `<p>${status.online ? 'Anyone signed in to Tubs Desktop or dash.tubs.dev with the linked account can use this dashboard, files and terminals. Shebang Connect can read traffic it relays.' : 'Waiting for this machine to reach Shebang Connect.'}</p>
      <div class="access-controls"><a class="btn" href="/v1/remote-dashboard">Refresh status</a>
        <button type="button" id="disconnect" class="btn btn-quiet" aria-haspopup="dialog">Turn off remote control</button></div>`
    : `<p>Approve only your own Shebang account. Anyone signed in to Tubs Desktop or dash.tubs.dev with that account will be able to use this dashboard, files and terminals. Shebang Connect can read traffic it relays.</p>
      <label class="admin-field">One-time approval<input id="approval" type="password" autocomplete="off" required maxlength="43" aria-describedby="help error" placeholder="Paste approval"></label>
      <p class="approval-help" id="help">Get an approval at <a href="${portal}/" target="_blank" rel="noopener">${new URL(portal).host}</a>. It’s valid for five minutes.</p>
      <div class="actions"><button class="btn btn-primary">Allow remote control</button></div>`}
    <div class="notice" data-tone="bad" role="alert" id="error"></div>
  </form></section></main>
  ${status.enabled ? `<dialog class="popup confirm-dialog" aria-labelledby="confirm" aria-describedby="remote-route remote-effect">
    <h2 id="confirm">Turn off remote control?</h2>${route}
    <div class="actions"><button type="button" class="btn btn-danger" id="confirm-disconnect">Turn off</button></div>
    <button type="button" class="btn popup-close" id="cancel" autofocus>Close</button></dialog>` : ''}
  <script nonce="${nonce}">
  const form=document.querySelector('form'), dialog=document.querySelector('dialog');
  const input=form.querySelector('input'), button=form.querySelector('button'), error=document.querySelector('#error');
  async function change(){
    if(button.disabled)return;
    button.disabled=true;
    error.textContent='';
    try{
      if(input && input.value.length !== 43)throw Error('Paste the entire one-time approval from your Fleet.');
      const r=await fetch('/v1/remote-dashboard',{method:'POST',headers:{'x-tubd-csrf':'1','content-type':'application/json'},
        body:JSON.stringify({enabled:!!input,code:input?.value})});
      if(!r.ok)throw Error((await r.json()).error);
      location.reload();
    }catch(err){
      error.textContent=err.message;
      button.disabled=false;
      if(input){input.setAttribute('aria-invalid','true');input.focus();input.select();}
      else button.focus();
    }
  }
  if(dialog){
    // Synchronize waiting and external revocation without disturbing a
    // confirmation or any form being filled out.
    const online=${status.online};
    async function statusCheck(){
      try {
        if(!document.hidden && !dialog.open && !button.disabled){
          const r=await fetch('/v1/connect');
          if(r.ok){
            const state=await r.json();
            if(!dialog.open && !button.disabled && (!state.enabled || online!==state.online))return location.reload();
          }
        }
      }catch{}
      setTimeout(statusCheck,online?12000:3000);
    }
    setTimeout(statusCheck,online?12000:3000);
    button.onclick=()=>dialog.showModal();
    document.querySelector('#cancel').onclick=()=>dialog.close();
    // As in the dashboard: a press that begins and ends outside closes it.
    let outside=false;
    dialog.onpointerdown=e=>{outside=e.target===dialog;};
    dialog.onclick=e=>{if(outside && e.target===dialog)dialog.close();};
    document.querySelector('#confirm-disconnect').onclick=()=>{dialog.close();change();};
  }else {
    input.oninput=()=>{input.removeAttribute('aria-invalid');error.textContent='';};
    form.onsubmit=e=>{e.preventDefault();change();};
  }

  </script></body></html>`;
  return { headers, body };
}
