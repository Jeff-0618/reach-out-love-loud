// Admin console. The session token lives only in sessionStorage; every call is checked by the database.
import { api, NetworkError, ApiError } from './api.js';
import { qrSvg, pieceQrUrl, joinUrl, prettyShort } from './qr.js';
import { layoutSeeds } from './layout.mjs';

const $ = (s, r = document) => r.querySelector(s);
const root = $('#root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SS = 'hl.admin.v1';
const get = (k) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* noop */ } };
const del = (k) => { try { sessionStorage.removeItem(k); } catch { /* noop */ } };

let token = get(SS);
let event = new URLSearchParams(location.search).get('e') || get(SS + '.event') || 'demo';
let ov = null;            // overview
let events = [];
let timer = null;
let toastT;
const PALETTE = ['#E0A458', '#E9E2D0', '#7FA88B', '#8FA8C8', '#C98F9B', '#B5A0D6', '#D98C7A', '#9FC3B0', '#C9B26B'];
const STATUS = { lobby: '未开始', running: '进行中', paused: '已暂停', completed: '已完成', ended: '已结束' };
const OUT = { success: '成功', already_claimed: '已领取', wrong_group: '错误组别', invalid_code: '无效二维码', own_piece: '扫自己', not_running: '未开放', stale_generation: '旧一轮', admin_claim: '管理员解锁' };
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');
const fmtT = (t) => (t ? new Date(t).toLocaleTimeString('zh-CN', { hour12: false }) : '—');
const fp = (t) => (t ? t.slice(0, 4) + '…' + t.slice(-4) : '');

function toast(msg) {
  document.querySelector('.toastmsg')?.remove();
  const d = document.createElement('div'); d.className = 'toastmsg'; d.textContent = msg; document.body.appendChild(d);
  clearTimeout(toastT); toastT = setTimeout(() => d.remove(), 3500);
}

// ---------------------------------------------------------------- login
function renderLogin(msg) {
  clearInterval(timer);
  $('#who').textContent = '';
  root.innerHTML = `<section class="card" style="max-width:420px;margin:40px auto">
    <h1 class="h1">管理员登录</h1>
    <p class="muted">需要管理员口令。玩家的加入链接无法进入此页面。</p>
    ${msg ? `<p class="notice error" role="alert">${esc(msg)}</p>` : ''}
    <form id="login" class="stack">
      <input id="pass" class="text-input" type="password" autocomplete="current-password" placeholder="管理员口令" aria-label="管理员口令">
      <button class="btn primary" type="submit">登录</button>
    </form></section>`;
  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = $('#pass').value;
    try {
      const r = await api.admin.login(pass);
      if (r.ok) { token = r.token; set(SS, token); await load(true); }
      else renderLogin({ BAD_PASSCODE: '口令不正确。', LOCKED: '尝试次数过多，已暂时锁定 5 分钟。', NOT_CONFIGURED: '尚未设置管理员口令（请先在数据库执行 game.set_admin_passcode）。' }[r.error] || '登录失败。');
    } catch (err) { renderLogin(err instanceof NetworkError ? '网络不稳定，请重试。' : '后端尚未就绪：' + err.message); }
  });
}

// ---------------------------------------------------------------- data
async function load(first = false) {
  if (!token) return renderLogin();
  try {
    const evs = await api.admin.events(token);
    if (!evs.ok) { token = null; del(SS); return renderLogin('登录已过期，请重新登录。'); }
    events = evs.events;
    if (!events.find((e) => e.slug === event) && events.length) event = events[0].slug;
    if (!events.length) { ov = null; return renderEmpty(); }
    const r = await api.admin.overview(token, event);
    if (!r.ok) { if (r.error === 'UNAUTHORIZED') { token = null; del(SS); return renderLogin('登录已过期，请重新登录。'); } return renderEmpty(); }
    ov = r; render();
    if (first) { clearInterval(timer); timer = setInterval(() => { if (!document.hidden && !openDialog) load(); }, 3000); }
  } catch (e) {
    $('#who').textContent = e instanceof NetworkError ? '⚠ 网络不稳定，重试中…' : '⚠ ' + e.message;
  }
}

function renderEmpty() {
  $('#who').innerHTML = '已登录 · <a href="#" id="logout">退出</a>';
  $('#logout').onclick = logout;
  root.innerHTML = `<section class="card"><h1 class="h1">还没有初始化游戏</h1>
    <p class="muted">点击下面的按钮创建 5 人 Demo（3 组、5 块拼图、5 个独立 QR 身份）。</p>
    <button id="init-demo" class="btn primary" type="button">初始化 5 人 Demo</button></section>`;
  $('#init-demo').onclick = () => doInitDemo();
}

async function logout(e) { e && e.preventDefault(); try { await api.admin.logout(token); } catch { /* noop */ } token = null; del(SS); renderLogin(); }

// ---------------------------------------------------------------- confirm dialog (typed word)
let openDialog = false;
function confirmWord(title, body, word) {
  return new Promise((resolve) => {
    const d = $('#confirm'); openDialog = true;
    $('#confirm-title').textContent = title; $('#confirm-body').textContent = body; $('#confirm-word').textContent = word;
    const input = $('#confirm-input'), ok = $('#confirm-ok'); input.value = ''; ok.disabled = true;
    input.oninput = () => { ok.disabled = input.value.trim() !== word; };
    d.onclose = () => { openDialog = false; resolve(d.returnValue === 'ok' && input.value.trim() === word); };
    d.showModal(); input.focus();
  });
}

// ---------------------------------------------------------------- actions
async function guard(fn, okMsg) {
  try {
    const r = await fn();
    if (r && r.ok === false) {
      const m = { UNAUTHORIZED: '登录已过期', CONFIRM_REQUIRED: '需要确认', ALREADY_COMPLETED: '游戏已完成，请先重置或撤回拼图', NOT_CLAIMED: '该拼图未被领取', ALREADY_CLAIMED: '该拼图已被领取' }[r.error] || r.error;
      toast('失败：' + m); if (r.error === 'UNAUTHORIZED') { token = null; del(SS); renderLogin('登录已过期，请重新登录。'); }
      return r;
    }
    if (okMsg) toast(okMsg);
    await load();
    return r;
  } catch (e) { toast('出错：' + (e instanceof NetworkError ? '网络不稳定，请重试' : e.message)); }
}
const setStatus = (s) => guard(() => api.admin.setStatus(token, event, s), '已设置为：' + STATUS[s]);
async function doReset() {
  if (!await confirmWord('重置全部进度', '所有拼图将恢复为未领取，大荧幕会温柔地暗下来，旧一轮的二维码请求将被拒绝。玩家身份和二维码不变。', 'RESET')) return;
  guard(() => api.admin.reset(token, event, 'RESET'), '已重置，可以重新演示');
}
async function doInitDemo() {
  if (!await confirmWord('重新初始化 5 人 Demo', '将重新生成全部玩家加入链接与二维码（已印出的旧卡片会失效），并清空扫描记录。', 'INIT')) return;
  event = 'demo'; set(SS + '.event', event);
  const r = await guard(() => api.admin.initDemo(token, '', 'INIT'), 'Demo 已重新初始化');
  if (r && r.ok) { $('#who').textContent = ''; }
}
async function doPiece(no, action) {
  const note = prompt(action === 'reset' ? `撤回拼图 ${no}？可写一句原因（选填）` : `手动解锁拼图 ${no}？可写一句原因（选填）`, '');
  if (note === null) return;
  guard(() => api.admin.pieceAction(token, event, no, action, note), action === 'reset' ? `拼图 ${no} 已撤回` : `拼图 ${no} 已手动解锁`);
}

async function doInitFormal() {
  const groupsN = Number($('#f-groups').value), per = Number($('#f-per').value);
  const text = $('#f-roster').value.trim();
  let groups, roster;
  if (text) {
    const rows = text.split(/\r?\n/).map((l) => l.split(/[,\t，]/).map((x) => x.trim())).filter((r) => r[0]);
    const gids = [...new Set(rows.map((r) => r[1] || 'A'))];
    groups = gids.map((id, i) => ({ id, name: `${id} 组`, color: PALETTE[i % PALETTE.length] }));
    roster = rows.map((r) => ({ name: r[0], group: r[1] || 'A', age_band: r[2] || '', clue: r[3] || '' }));
  } else {
    if (!(groupsN >= 2 && groupsN <= 26 && per >= 1 && per <= 40)) return toast('组数 2–26，每组人数 1–40');
    groups = Array.from({ length: groupsN }, (_, i) => ({ id: String.fromCharCode(65 + i), name: `${String.fromCharCode(65 + i)} 组`, color: PALETTE[i % PALETTE.length] }));
    roster = [];
    groups.forEach((g) => { for (let i = 0; i < per; i++) roster.push({ name: `参与者 ${String(roster.length + 1).padStart(2, '0')}`, group: g.id }); });
  }
  const n = roster.length, sizes = {};
  roster.forEach((r) => { sizes[r.group] = (sizes[r.group] || 0) + 1; });
  const maxSize = Math.max(...Object.values(sizes));
  if (maxSize * 2 > n) return toast(`不可行：最大组 ${maxSize} 人超过总人数 ${n} 的一半，无法保证每组只领取其他组持有的拼图。`);
  if (!await confirmWord(`初始化正式模式（${groups.length} 组 ${n} 人）`, '将创建/覆盖「formal」活动：重新生成全部玩家加入链接、二维码和拼图归属，并清空其扫描记录。', 'INIT')) return;
  event = 'formal'; set(SS + '.event', event);
  const seed = $('#f-seed').value.trim();
  const r = await guard(() => api.admin.initFormal(token, groups, roster, layoutSeeds(n, seed || 'formal'), seed, 'INIT', $('#f-name').value.trim() || 'Formal Event'), `正式模式已初始化：${n} 人`);
  if (r && r.ok === false) return;
}

// ---------------------------------------------------------------- rendering
function render() {
  const st = ov.state, v = ov.validation;
  $('#who').innerHTML = `已登录 · <a href="#" id="logout">退出</a>`;
  $('#logout').onclick = logout;
  const origin = location.origin;
  const evOpts = events.map((e) => `<option value="${esc(e.slug)}" ${e.slug === event ? 'selected' : ''}>${esc(e.slug)} · ${esc(e.mode === 'demo' ? '5人 Demo' : '正式')} · ${esc(STATUS[e.status])}</option>`).join('');
  const screens = ov.screens.map((s) => {
    const lag = st.version - (s.seen_version ?? -1);
    const state = s.age_s > 20 ? ['bad', '离线'] : s.net === 'down' ? ['warn', '断网重连中'] : lag <= 0 ? ['ok', '已同步'] : ['warn', `落后 ${lag}`];
    return `<tr><td class="mono">${esc(s.screen_id)}</td><td><span class="tag ${state[0]}">${state[1]}</span></td><td>${esc(s.lit ?? '—')} / ${st.total}</td><td>${s.age_s}s 前</td></tr>`;
  }).join('') || '<tr><td colspan="4" class="muted">没有大荧幕在线 — 请打开「大荧幕」。</td></tr>';

  const pieceRows = ov.pieces.map((p) => `<tr>
    <td>${p.no}</td><td>${esc(p.owner_group)}</td><td>${esc(p.holder_name)} <span class="muted">(${esc(p.holder_group)})</span></td>
    <td>${p.status === 'claimed' ? `<span class="tag ok">已领取</span>` : '<span class="tag">未领取</span>'}</td>
    <td>${p.status === 'claimed' ? `${esc(p.claimed_by || '管理员')} · ${fmtT(p.claimed_at)}${p.claimed_via === 'admin' ? ' (手动)' : ''}` : ''}</td>
    <td>${p.status === 'claimed' ? `<button class="btn small danger" data-piece="${p.no}" data-a="reset">撤回</button>` : `<button class="btn small" data-piece="${p.no}" data-a="force_claim">手动解锁</button>`}</td></tr>`).join('');

  const playerRows = ov.participants.map((p) => `<tr>
    <td>${p.seq}</td>
    <td><input class="inline-input" data-name="${p.seq}" value="${esc(p.name)}" maxlength="60" aria-label="姓名 ${p.seq}"> <button class="btn small ghost" data-save="${p.seq}">保存</button></td>
    <td>${esc(p.group)}</td><td class="mono">${esc(p.code)}</td><td>${p.holder_piece_no ?? ''}</td>
    <td>${esc(p.target_name ? '→ ' + p.target_name : '')}</td>
    <td><button class="btn small ghost" data-copy="${esc(joinUrl(origin, p.join_token))}">复制加入链接</button></td></tr>`).join('');

  const claimRows = ov.claims.slice(0, 60).map((c) => `<tr>
    <td>${fmt(c.at)}</td><td>${esc(c.scanner_name || '—')}${c.scanner_group ? ` <span class="muted">(${esc(c.scanner_group)})</span>` : ''}</td>
    <td>${c.piece_no ?? '—'}</td>
    <td><span class="tag ${c.outcome === 'success' || c.outcome === 'admin_claim' ? (c.superseded ? 'warn' : 'ok') : c.outcome === 'already_claimed' || c.outcome === 'not_running' || c.outcome === 'stale_generation' ? 'warn' : 'bad'}">${esc(OUT[c.outcome] || c.outcome)}</span>${c.superseded ? ' <span class="muted">(已撤回)</span>' : ''}</td>
    <td class="muted">第 ${c.generation} 轮</td></tr>`).join('') || '<tr><td colspan="5" class="muted">还没有扫描记录</td></tr>';

  const auditRows = ov.audit.slice(0, 40).map((a) => `<tr><td>${fmt(a.at)}</td><td>${esc(a.action)}</td><td class="mono">${esc(JSON.stringify(a.detail))}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">无</td></tr>';

  const problems = v.problems && v.problems.length
    ? `<div class="notice error">${v.problems.map((x) => '• ' + esc(x)).join('<br>')}</div>` : '<span class="tag ok">全部通过</span>';

  const keep = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.name; // keep focus while typing
  if (keep && document.activeElement.matches('input')) return;       // don't clobber an input being edited

  root.innerHTML = `
    <section class="card">
      <div class="bar">
        <label class="small muted">活动 <select id="ev" class="text-input" style="width:auto;padding:6px 10px">${evOpts}</select></label>
        <span class="pill s-${esc(st.status)}">${esc(STATUS[st.status])}</span>
        <span class="muted small">第 ${st.generation} 轮 · 版本 ${st.version}</span>
        <span class="spacer"></span>
        <a class="btn small" href="/game/screen?e=${esc(event)}" target="_blank" rel="noopener">打开大荧幕 ↗</a>
        <a class="btn small ghost" href="/game/demo" target="_blank" rel="noopener">演示说明 ↗</a>
      </div>
      <div class="bar" style="margin-top:14px">
        <button class="btn primary" id="b-start" ${st.status === 'running' || st.status === 'completed' ? 'disabled' : ''}>▶ 开始</button>
        <button class="btn" id="b-pause" ${st.status !== 'running' ? 'disabled' : ''}>⏸ 暂停</button>
        <button class="btn" id="b-end" ${st.status === 'ended' || st.status === 'lobby' ? 'disabled' : ''}>■ 结束</button>
        <span class="spacer"></span>
        <button class="btn danger" id="b-reset">全部重置…</button>
      </div>
    </section>

    <section class="card">
      <div class="kpi">
        <div><b>${st.claimed} / ${st.total}</b><span>已点亮拼图</span></div>
        <div><b>${ov.participants.length}</b><span>参与者</span></div>
        <div><b>${st.groups.length}</b><span>组别</span></div>
        <div><b>${ov.claims.filter((c) => c.outcome === 'success' && !c.superseded).length}</b><span>有效领取</span></div>
        <div><b>${ov.claims.filter((c) => !['success', 'admin_claim'].includes(c.outcome)).length}</b><span>被拦截的扫描</span></div>
      </div>
      <p class="small muted" style="margin:14px 0 6px">各组进度：${st.groups.map((g) => `<span class="tag" style="border-color:${esc(g.color)}">${esc(g.name)} ${g.claimed}/${g.needed}</span>`).join(' ')}</p>
      <p class="small" style="margin:6px 0">数据校验：${problems}</p>
    </section>

    <div class="grid2">
      <section class="card"><div class="eyebrow">大荧幕同步状态</div>
        <div class="scroll-x"><table><thead><tr><th>屏幕</th><th>状态</th><th>已显示</th><th>最近心跳</th></tr></thead><tbody>${screens}</tbody></table></div></section>
      <section class="card"><div class="eyebrow">显示与导出</div>
        <label class="row small"><input type="checkbox" id="c-names" ${ov.config.show_names !== false ? 'checked' : ''}> 大荧幕显示点亮者姓名</label>
        <label class="row small"><input type="checkbox" id="c-targets" ${ov.config.show_targets ? 'checked' : ''}> 玩家手机显示「要找的人」线索</label>
        <div class="row" style="margin-top:12px">
          <button class="btn small" data-csv="participants">参与者 CSV</button>
          <button class="btn small" data-csv="qr">QR 分配 CSV</button>
          <button class="btn small" data-csv="pieces">拼图状态 CSV</button>
          <button class="btn small" data-csv="claims">扫码记录 CSV</button>
          <button class="btn small" data-csv="audit">审计日志 CSV</button>
        </div>
        <div class="row" style="margin-top:10px"><button class="btn small primary" id="b-cards">打印 QR 卡（含加入二维码）</button></div>
        <p class="secret">QR 卡含玩家的个人加入凭证，请只打印给本人，不要上传到公开位置。导出的 CSV 只含 token 的缩略标识。</p></section>
    </div>

    <section class="card"><div class="eyebrow">拼图（每块唯一持有人 · 归属组别）</div>
      <div class="scroll-x"><table><thead><tr><th>#</th><th>归属组</th><th>持有人</th><th>状态</th><th>领取者</th><th>操作</th></tr></thead><tbody>${pieceRows}</tbody></table></div></section>

    <section class="card"><div class="eyebrow">玩家与二维码分配</div>
      <div class="scroll-x"><table><thead><tr><th>#</th><th>姓名</th><th>组</th><th>编号</th><th>持有拼图</th><th>线索目标</th><th>加入</th></tr></thead><tbody>${playerRows}</tbody></table></div></section>

    <div class="grid2">
      <section class="card"><div class="eyebrow">扫码记录（最近 60 条，含被拦截）</div>
        <div class="scroll-x"><table><thead><tr><th>时间</th><th>扫描者</th><th>拼图</th><th>结果</th><th>轮次</th></tr></thead><tbody>${claimRows}</tbody></table></div></section>
      <section class="card"><div class="eyebrow">管理员操作审计日志</div>
        <div class="scroll-x"><table><thead><tr><th>时间</th><th>操作</th><th>详情</th></tr></thead><tbody>${auditRows}</tbody></table></div></section>
    </div>

    <section class="card"><div class="eyebrow">初始化 / 模式</div>
      <div class="row"><button class="btn danger" id="b-init-demo">重新初始化 5 人 Demo…</button></div>
      <details style="margin-top:12px"><summary>切换到正式模式（可调整组数与人数）</summary>
        <div class="stack" style="margin-top:10px">
          <div class="row"><label class="small">组数 <input id="f-groups" class="inline-input" style="width:70px" type="number" min="2" max="26" value="9"></label>
            <label class="small">每组人数 <input id="f-per" class="inline-input" style="width:70px" type="number" min="1" max="40" value="5"></label>
            <label class="small">名称 <input id="f-name" class="inline-input" value="Formal Event"></label>
            <label class="small">随机种子(选填) <input id="f-seed" class="inline-input" style="width:110px"></label></div>
          <p class="small muted">或粘贴名单（每行：姓名,组别,年龄段,人物线索），会覆盖上面的组数与人数。每组人数不得超过总人数的一半。</p>
          <textarea id="f-roster" class="text-input" placeholder="小明,A,青年,戴着红色围巾&#10;小红,B,少年,"></textarea>
          <div class="row"><button class="btn" id="b-init-formal">校验并初始化正式模式…</button></div>
        </div></details></section>`;

  $('#ev').onchange = (e) => { event = e.target.value; set(SS + '.event', event); load(); };
  $('#b-start').onclick = () => setStatus('running');
  $('#b-pause').onclick = () => setStatus('paused');
  $('#b-end').onclick = () => setStatus('ended');
  $('#b-reset').onclick = doReset;
  $('#b-init-demo').onclick = doInitDemo;
  $('#b-init-formal').onclick = doInitFormal;
  $('#b-cards').onclick = openCards;
  const cfg = () => guard(() => api.admin.setConfig(token, event, $('#c-names').checked, $('#c-targets').checked), '显示设置已保存');
  $('#c-names').onchange = cfg; $('#c-targets').onchange = cfg;
  root.querySelectorAll('[data-piece]').forEach((b) => (b.onclick = () => doPiece(Number(b.dataset.piece), b.dataset.a)));
  root.querySelectorAll('[data-save]').forEach((b) => (b.onclick = () => {
    const seq = Number(b.dataset.save); const input = root.querySelector(`[data-name="${seq}"]`);
    guard(() => api.admin.updateParticipant(token, event, seq, input.value, ov.participants.find((p) => p.seq === seq).clue, ov.participants.find((p) => p.seq === seq).age_band), '已保存');
  }));
  root.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('加入链接已复制'); } catch { prompt('复制这个加入链接：', b.dataset.copy); } }));
  root.querySelectorAll('[data-csv]').forEach((b) => (b.onclick = () => exportCsv(b.dataset.csv)));
}

// ---------------------------------------------------------------- CSV export (no full secrets)
function csvCell(v) { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function download(name, rows) {
  const blob = new Blob(['﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function exportCsv(kind) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '');
  const gname = Object.fromEntries(ov.state.groups.map((g) => [g.id, g.name]));
  if (kind === 'participants') {
    download(`participants-${event}-${stamp}.csv`, [['编号', '显示名称', '组别', '年龄段', '人物线索', '持有拼图', '要找的人'],
      ...ov.participants.map((p) => [p.code, p.name, gname[p.group] || p.group, p.age_band, p.clue, p.holder_piece_no, p.target_name])]);
  } else if (kind === 'qr') {
    download(`qr-assignment-${event}-${stamp}.csv`, [['参与者编号', '参与者', '所持拼图', '拼图归属组别', 'QR token 标识(缩略)', '短代码末4位', '加入凭证标识(缩略)'],
      ...ov.pieces.map((p) => { const pl = ov.participants.find((x) => x.seq === p.holder_seq); return [pl.code, pl.name, p.no, gname[p.owner_group] || p.owner_group, fp(p.qr_token), p.short_code.slice(-4), fp(pl.join_token)]; })]);
  } else if (kind === 'pieces') {
    download(`puzzle-status-${event}-${stamp}.csv`, [['拼图编号', '归属组别', '持有人', '是否领取', '领取者', '领取时间', '领取方式'],
      ...ov.pieces.map((p) => [p.no, gname[p.owner_group] || p.owner_group, p.holder_name, p.status === 'claimed' ? '是' : '否', p.claimed_by || (p.status === 'claimed' ? '管理员' : ''), p.claimed_at || '', p.claimed_via || ''])]);
  } else if (kind === 'claims') {
    download(`scan-audit-${event}-${stamp}.csv`, [['扫描时间', '轮次', '参与者', '参与者组', '目标拼图', '结果', '已撤回', '请求ID'],
      ...ov.claims.map((c) => [c.at, c.generation, c.scanner_name, c.scanner_group, c.piece_no, OUT[c.outcome] || c.outcome, c.superseded ? '是' : '', c.request_id])]);
  } else if (kind === 'audit') {
    download(`admin-audit-${event}-${stamp}.csv`, [['时间', '操作者', '操作', '详情'], ...ov.audit.map((a) => [a.at, a.actor, a.action, JSON.stringify(a.detail)])]);
  }
  toast('已导出 CSV');
}

// ---------------------------------------------------------------- printable QR cards
function openCards() {
  const origin = location.origin, gcol = Object.fromEntries(ov.state.groups.map((g) => [g.id, g]));
  const cards = ov.participants.map((p) => {
    const piece = ov.pieces.find((x) => x.holder_seq === p.seq);
    const g = gcol[p.group];
    return `<article class="card"><header><b>${esc(p.name)}</b><span style="background:${esc(g.color)}"></span></header>
      <div class="meta">${esc(g.name)} · 编号 ${esc(p.code)}</div>
      <div class="pair"><figure>${qrSvg(joinUrl(origin, p.join_token), { label: '加入' })}<figcaption>① 我的加入二维码<br><small>只给我自己用 · 用手机相机扫描一次</small></figcaption></figure>
      <figure>${qrSvg(pieceQrUrl(origin, piece.qr_token), { label: '拼图' })}<figcaption>② 我的拼图二维码 · 拼图 ${piece.no}<br><b class="short">${esc(prettyShort(piece.short_code))}</b></figcaption></figure></div>
      <p class="rule">先完成线下互动，再让对方扫描 ②。扫描别人的二维码前，也请先完成对方的互动任务。</p></article>`;
  }).join('');
  const html = `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><title>QR 卡 · ${esc(event)}</title><style>
    body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;margin:0;padding:12px;color:#1D2133;background:#fff}
    .toolbar{position:sticky;top:0;background:#fff;padding:8px 0 12px}
    .card{break-inside:avoid;border:1.5px solid #1D2133;border-radius:14px;padding:12px 14px;margin:0 0 12px;width:calc(50% - 8px);display:inline-block;vertical-align:top;margin-right:12px}
    header{display:flex;justify-content:space-between;align-items:center;font-size:20px} header span{width:18px;height:18px;border-radius:50%;border:1px solid #1D2133}
    .meta{color:#555;margin:2px 0 8px;font-size:13px}.pair{display:flex;gap:10px}figure{margin:0;flex:1;text-align:center;font-size:11.5px;line-height:1.4}
    figure svg{width:100%;height:auto;display:block}.short{font-family:Consolas,monospace;font-size:15px;letter-spacing:.14em}
    .rule{font-size:11px;color:#444;margin:8px 0 0} small{color:#a33}
    @media print{.toolbar{display:none}body{padding:0} .card{width:calc(50% - 10px)}}
  </style></head><body><div class="toolbar"><button onclick="print()">打印 / 另存为 PDF</button> <span style="color:#a33">含个人加入凭证 — 仅发给本人，勿公开。</span></div>${cards}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------------------------------------------------------- boot
load(true);
