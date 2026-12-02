// Player (phone) page: identity via admin-issued join link, own QR, camera / manual claim.
// The phone never decides whether a claim succeeded - only the server's reply counts.
import { api, NetworkError } from './api.js';
import { qrSvg, pieceQrUrl, extractCode, prettyShort } from './qr.js';
import { startScanner, cameraSupported } from './scanner.js';
import { GameAudio } from './audio.js';

const LS_TOKEN = 'hl.join.v1';
const SS_PENDING_CODE = 'hl.pendingCode.v1';
const audio = new GameAudio();
const $ = (s) => document.querySelector(s);
const app = $('#app');

const store = {
  get: (k, s = false) => { try { return (s ? sessionStorage : localStorage).getItem(k); } catch { return null; } },
  set: (k, v, s = false) => { try { (s ? sessionStorage : localStorage).setItem(k, v); } catch { /* private mode */ } },
  del: (k, s = false) => { try { (s ? sessionStorage : localStorage).removeItem(k); } catch { /* noop */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

let token = store.get(LS_TOKEN);
let ps = null;            // last good player state from the server
let net = 'connecting';   // connecting | ok | down
let pending = null;       // {code, reqId, gen} claim sent but not confirmed (network failure)
let result = null;        // last claim result card
let busy = false;
let scanner = null;
const soundedRequests = new Set();
let sig = '';

const STATUS_LABEL = { lobby: '等待开始', running: '进行中', paused: '已暂停', completed: '已完成', ended: '已结束' };
const NOT_RUNNING = {
  lobby: '活动还没有开始，请等待工作人员宣布开始。',
  paused: '活动暂时暂停，请稍候。',
  completed: '所有拼图都已完成，真好！',
  ended: '活动已经结束。',
};
const OUTCOME_LABEL = {
  success: '领取成功', already_claimed: '已被领取', wrong_group: '不是本组的拼图', invalid_code: '二维码无效',
  own_piece: '自己的二维码', not_running: '活动未开放', stale_generation: '新一轮已开始', admin_claim: '管理员解锁',
};

// ------------------------------------------------------------ boot / identity
function readHash() {
  const h = location.hash.replace(/^#/, '');
  if (!h) return;
  const params = new URLSearchParams(h);
  const j = params.get('j'), p = params.get('p');
  if (j && /^[0-9a-f]{20,200}$/i.test(j)) { token = j.toLowerCase(); store.set(LS_TOKEN, token); }
  if (p) store.set(SS_PENDING_CODE, p.slice(0, 400), true);
  history.replaceState(null, '', location.pathname + location.search);
}

function renderJoin(msg) {
  app.innerHTML = `
    <section class="card center">
      <h1 class="h1">欢迎来到 Search &amp; Light</h1>
      <p class="muted">请使用工作人员发给你的<strong>个人加入链接</strong>或<strong>加入二维码</strong>进入游戏。<br>也可以把加入链接/加入码粘贴在下面。</p>
      ${msg ? `<p class="notice error" role="alert">${esc(msg)}</p>` : ''}
      <form id="join-form" class="stack" autocomplete="off">
        <input id="join-input" class="text-input" placeholder="粘贴加入链接或加入码" aria-label="加入链接或加入码" spellcheck="false">
        <button class="btn primary" type="submit">进入</button>
      </form>
      <p class="tiny muted">身份只由加入链接确认，不需要账号或密码。</p>
    </section>`;
  $('#join-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = $('#join-input').value.trim();
    const m = raw.match(/[#?&]j=([0-9a-fA-F]{20,200})/) || raw.match(/^([0-9a-fA-F]{20,200})$/);
    if (!m) return renderJoin('这不像有效的加入链接，请向工作人员确认。');
    token = m[1].toLowerCase(); store.set(LS_TOKEN, token);
    await refresh(true);
  });
}

// ------------------------------------------------------------ polling
async function refresh(force = false) {
  if (!token) return renderJoin();
  try {
    const s = await api.playerState(token, { timeoutMs: 7000 });
    setNet('ok');
    if (!s.ok) {
      if (s.error === 'UNAUTHORIZED') { store.del(LS_TOKEN); token = null; ps = null; return renderJoin('这个身份无效或已被更换，请向工作人员重新索取加入链接。'); }
      return;
    }
    const genChanged = ps && ps.generation !== s.generation;
    ps = s;
    if (genChanged) { pending = null; result = { kind: 'info', title: '新一轮游戏开始了', text: '页面已更新，可以重新开始寻找。' }; }
    const next = JSON.stringify([s.version, s.generation, s.status, s.claimed, s.me, s.my_piece, s.group_progress, s.target, s.targets, s.history.length && s.history[0], !!pending, result]);
    if (force || next !== sig) { sig = next; render(); }
    maybeConfirmDeepLink();
  } catch (e) {
    setNet('down');
    if (!ps) app.innerHTML = '<section class="card center"><p class="notice warn" role="alert">网络暂时不稳定，正在重试连接…</p></section>';
  }
}

function setNet(v) {
  net = v;
  const d = $('#netdot');
  d.dataset.state = v;
  $('#nettext').textContent = v === 'ok' ? '已连接' : v === 'down' ? '网络不稳定，重连中…' : '连接中';
}

// ------------------------------------------------------------ rendering
function render() {
  if (!ps) return;
  const me = ps.me, mp = ps.my_piece, mode = ps.mode;
  const origin = location.origin;
  const total = ps.total || 0;
  const dots = Array.from({ length: Math.min(total, 60) }, (_, i) => `<i class="${i < ps.claimed ? 'on' : ''}"></i>`).join('');
  const gp = ps.group_progress;
  const canScan = ps.status === 'running';
  const statusNote = ps.status !== 'running' ? `<p class="notice info">${esc(NOT_RUNNING[ps.status] || '')}</p>` : '';

  app.innerHTML = `
    ${resultHtml()}
    <section class="card id-card" style="--g:${esc(me.group.color)}">
      <div class="id-row">
        <div class="avatar" aria-hidden="true">${esc(String(me.seq).padStart(2, '0'))}</div>
        <div class="id-main">
          <div class="name">${esc(me.name)}</div>
          <div class="meta"><span class="gdot"></span>${esc(me.group.name)} · 编号 ${esc(me.code)}${me.age_band ? ' · ' + esc(me.age_band) : ''}</div>
        </div>
        <span class="pill s-${esc(ps.status)}">${esc(STATUS_LABEL[ps.status] || ps.status)}</span>
      </div>
      ${mode === 'demo' ? '<p class="tiny muted">5 人演示模式</p>' : ''}
    </section>

    ${targetsHtml()}

    <section class="card">
      <div class="eyebrow">进度</div>
      <div class="dots" aria-hidden="true">${dots}</div>
      <p class="progress-text"><strong>${ps.claimed} / ${total}</strong> 块拼图已点亮${ps.status === 'completed' ? ' ✨ 画作完成！' : ''}</p>
      <p class="tiny muted">你们组 ${gp.claimed} / ${gp.needed}</p>
    </section>

    <section class="card scan-card">
      <div class="eyebrow">领取拼图</div>
      ${statusNote}
      <p class="rule">请先与对方<strong>完成指定的线下互动</strong>，再扫描对方的二维码。二维码可以被拍照复制，请诚信使用。</p>
      <button id="btn-scan" class="btn primary big" type="button" ${canScan ? '' : 'disabled'}>📷 扫描对方二维码</button>
      <button id="btn-manual" class="btn ghost" type="button" ${canScan ? '' : 'disabled'}>相机不能用？手动输入短代码</button>
    </section>

    <section class="card qr-card">
      <div class="eyebrow">我的二维码 · 拼图 ${esc(mp.no)}</div>
      <div class="qr-wrap ${mp.claimed ? 'claimed' : ''}">${qrSvg(pieceQrUrl(origin, mp.qr_token), { label: '我的拼图二维码' })}</div>
      <div class="short" aria-label="短代码">${esc(prettyShort(mp.short_code))}</div>
      <p class="tiny muted center">${mp.claimed ? `这块拼图已被${mp.claimed_by ? ' ' + esc(mp.claimed_by) + ' ' : ''}领取 ✓` : '向寻找你的人出示。对方需先完成互动任务。'}</p>
    </section>

    ${historyHtml()}
    <footer class="foot tiny muted center">每一次领取都由服务器确认 · 刷新或换手机不会丢失进度</footer>`;

  $('#btn-scan').addEventListener('click', openScanner);
  $('#btn-manual').addEventListener('click', openManual);
  document.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', onAct));
}

function resultHtml() {
  const pc = store.get(SS_PENDING_CODE, true);
  let confirm = '';
  if (pc && ps && ps.status) {
    confirm = `<section class="card notice-card info" role="alert"><strong>你扫描到了一个拼图二维码</strong>
      <p class="muted">请确认你已经和对方完成了线下互动，再点击领取。</p>
      <div class="row"><button class="btn primary" data-act="confirm-deeplink" type="button">确认领取</button>
      <button class="btn ghost" data-act="cancel-deeplink" type="button">取消</button></div></section>`;
  }
  if (!result) return confirm;
  const r = result;
  return confirm + `<section class="card notice-card ${esc(r.kind)}" role="${r.kind === 'error' ? 'alert' : 'status'}">
    <strong>${esc(r.title || '')}</strong>
    ${r.text ? `<p>${esc(r.text)}</p>` : ''}
    <div class="row">
      ${r.retry ? '<button class="btn primary" data-act="retry" type="button">重试</button>' : ''}
      ${r.kind !== 'pending' ? '<button class="btn ghost small" data-act="dismiss" type="button">知道了</button>' : ''}
    </div></section>`;
}

function historyHtml() {
  const h = (ps.history || []).slice(0, 6);
  if (!h.length) return '';
  const rows = h.map((x) => {
    const t = new Date(x.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `<li class="${x.outcome === 'success' && !x.superseded ? 'ok' : ''}"><span>${esc(t)}</span><span>${esc(OUTCOME_LABEL[x.outcome] || x.outcome)}${x.piece_no ? ' · 拼图 ' + esc(x.piece_no) : ''}${x.superseded ? '（已撤回）' : ''}</span></li>`;
  }).join('');
  return `<section class="card"><div class="eyebrow">最近的扫描</div><ul class="hist">${rows}</ul></section>`;
}

function onAct(e) {
  const a = e.currentTarget.dataset.act;
  if (a === 'dismiss') { result = null; sig = ''; render(); }
  else if (a === 'retry' && pending) doClaim(pending.code, true);
  else if (a === 'confirm-deeplink') { const c = store.get(SS_PENDING_CODE, true); store.del(SS_PENDING_CODE, true); if (c) doClaim(c); }
  else if (a === 'cancel-deeplink') { store.del(SS_PENDING_CODE, true); sig = ''; render(); }
}
function maybeConfirmDeepLink() { /* confirmation card is rendered by resultHtml() */ }

// ------------------------------------------------------------ claiming
async function doClaim(raw, retry = false) {
  const code = extractCode(raw);
  if (!code || busy || !ps) return;
  busy = true;
  const reqId = retry && pending ? pending.reqId : uuid();
  const gen = retry && pending ? pending.gen : ps.generation;     // a retry keeps the ORIGINAL request identity
  pending = { code, reqId, gen };
  result = { kind: 'pending', title: '正在向服务器确认…', text: '' };
  sig = ''; render();
  try {
    const r = await api.claim(token, code, reqId, gen);
    pending = null;
    setNet('ok');
    result = describe(r);
    if (r.outcome === 'success') {
      if (!soundedRequests.has(reqId)) {          // sound + haptics exactly once per confirmed success
        soundedRequests.add(reqId);
        try { navigator.vibrate && navigator.vibrate([60, 40, 90]); } catch { /* noop */ }
        audio.phoneSuccess();
      }
    }
  } catch (e) {
    if (e instanceof NetworkError) {
      setNet('down');
      result = { kind: 'error', title: '没有确认', text: '网络暂时不稳定，这次领取尚未确认，请重试。', retry: true };
    } else {
      pending = null;
      result = { kind: 'error', title: '服务器暂时无法处理', text: '请稍后再试，或联系工作人员。' };
    }
  } finally {
    busy = false;
  }
  sig = ''; await refresh(true);
}

/** "Who do we still need to find?" - a group needs as many pieces as it has members, so list ALL that are left. */
function targetsHtml() {
  if (Array.isArray(ps.targets)) {
    if (!ps.targets.length) {
      return ps.group_progress && ps.group_progress.needed
        ? '<section class="card clue"><div class="eyebrow">你们组的拼图</div><div class="clue-text">✓ 已经全部领取！等其他组完成吧。</div></section>' : '';
    }
    const items = ps.targets.map((t) => `<li>${esc(t.clue || t.name)}</li>`).join('');
    return `<section class="card clue"><div class="eyebrow">你们组还需要找 ${ps.targets.length} 个人</div><ul class="clue-list">${items}</ul>
      <p class="tiny muted">你们组的任何一位成员领取都算数，找到就行；不用每个人都找。</p></section>`;
  }
  return ps.target ? `<section class="card clue"><div class="eyebrow">你要寻找的人</div><div class="clue-text">${esc(ps.target.clue || ps.target.name)}</div></section>` : '';
}
const leftText = (n) => (n === undefined || n === null ? '' : n > 0 ? ` 你们组还需要 ${n} 块。` : ' 你们组需要的拼图已经全部领取！');

function describe(r) {
  switch (r.outcome) {
    case 'success':
      return { kind: 'success', title: `获得了拼图 ${r.piece_no}！`, text: (r.completed ? '最后一块！大荧幕上的画作完整显现了。' : `大荧幕正在点亮…（${r.claimed} / ${r.total}）`) + leftText(r.group_left) };
    case 'already_claimed':
      return { kind: 'warn', title: '已领取', text: '这块拼图已经领取过了' + (r.claimed_by_name ? `（${r.claimed_by_name} 已领取）` : '') + (r.group_left === 0 ? '。你们组需要的拼图已经全部领取，不用再扫了，等其他组完成吧。' : '，请寻找下一块。' + leftText(r.group_left)) };
    case 'wrong_group':
      return { kind: 'warn', title: '不是你们组的拼图', text: '这不是你们组需要的拼图，请继续寻找正确人物。' + (r.owner_group ? `（这块属于 ${r.owner_group} 组）` : '') };
    case 'invalid_code':
      return { kind: 'error', title: '二维码无效', text: '二维码无效，请向工作人员确认。' };
    case 'own_piece':
      return { kind: 'warn', title: '这是你自己的二维码', text: '请去寻找其他人，扫描他们的二维码。' };
    case 'not_running':
      return { kind: 'info', title: '现在还不能领取', text: NOT_RUNNING[r.status] || '活动当前不开放领取。' };
    case 'stale_generation':
      return { kind: 'info', title: '新一轮游戏已开始', text: '页面已更新到最新一轮，请重新扫描。' };
    case 'rate_limited':
      return { kind: 'warn', title: '操作太频繁', text: '请稍候几秒再试。' };
    case 'unauthorized':
      store.del(LS_TOKEN); token = null;
      return { kind: 'error', title: '身份无效', text: '请向工作人员重新索取你的加入链接。' };
    default:
      return { kind: 'error', title: '出了点问题', text: '请稍后重试，或联系工作人员。' };
  }
}

// ------------------------------------------------------------ scanner / manual entry
async function openScanner() {
  audio.unlock();                    // user gesture: lets the success chime play later
  const sheet = $('#sheet'); const hint = $('#sheet-hint');
  sheet.hidden = false; hint.textContent = '正在打开相机…';
  if (!cameraSupported() && !navigator.mediaDevices) { return cameraFailed('insecure'); }
  try {
    scanner = await startScanner($('#video'), async (text) => {
      closeScanner();
      await doClaim(text);
    });
    hint.textContent = '把对方的二维码放进框内。';
  } catch (e) { cameraFailed(e.kind || 'unknown'); }
}
function cameraFailed(kind) {
  const msg = {
    denied: '相机权限被拒绝。请在浏览器设置里允许使用相机，或改用手动输入短代码。',
    nocamera: '找不到可用的相机。请改用手动输入短代码。',
    busy: '相机正被其他应用占用。请关闭后重试，或改用手动输入短代码。',
    insecure: '当前连接不是 HTTPS，浏览器不允许使用相机。请改用手动输入短代码。',
    unsupported: '这个浏览器不支持网页相机。请改用手动输入短代码。',
  }[kind] || '无法打开相机。请改用手动输入短代码。';
  $('#sheet-hint').textContent = msg;
  $('#sheet-hint').classList.add('warn-text');
}
function closeScanner() {
  if (scanner) { scanner.stop(); scanner = null; }
  $('#sheet').hidden = true;
  $('#sheet-hint').classList.remove('warn-text');
}
function openManual() {
  closeScanner(); audio.unlock();
  $('#manual').hidden = false;
  const i = $('#manual-input'); i.value = ''; setTimeout(() => i.focus(), 50);
}
$('#sheet-close').addEventListener('click', closeScanner);
$('#sheet-manual').addEventListener('click', openManual);
$('#manual-close').addEventListener('click', () => { $('#manual').hidden = true; });
$('#manual-input').addEventListener('input', (e) => {
  const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  e.target.value = v.length > 4 ? v.slice(0, 4) + '-' + v.slice(4) : v;
});
$('#manual-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = $('#manual-input').value.replace(/[^A-Za-z0-9]/g, '');
  $('#manual').hidden = true;
  if (v.length < 4) return;
  await doClaim(v);
});

// ------------------------------------------------------------ start
readHash();
window.addEventListener('hashchange', () => { readHash(); refresh(true); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('online', () => refresh());
setNet('connecting');
refresh(true);
setInterval(() => { if (!document.hidden && !busy) refresh(); }, 3000);
