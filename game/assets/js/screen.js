// Big-screen controller. The SERVER state is the only truth: every poll returns the complete state, so a
// reload / reconnect always restores exactly what is lit. Animations and sounds are driven by the DIFFERENCE
// between what is already on screen and the newest server state - never by one-shot socket messages.
//
// Concept: one separated, misty TILE per group (A, B, C ...). Each person's piece is a CELL inside their group's tile (A1, A2 ...).
// Claiming a piece lights that corner of the painting (colour, glow, bells). Only when EVERY piece is lit do the tiles
// slide together into the complete painting - then the verse appears.
import { api, ApiError } from './api.js';
import { CONFIG } from './config.js';
import { PuzzleScene } from './puzzle-scene.js';
import { buildLayout } from './puzzle-layout.mjs';
import { Sky } from './sky.js';
import { GameAudio } from './audio.js';
import { easeOutCubic, easeInOutSine } from './ease.mjs';
import { currentArtwork } from './artwork.js';
import { FrameGovernor } from './frame-governor.mjs';
import { keepAwake } from './wakelock.mjs';

const qs = new URLSearchParams(location.search);
const EVENT = (qs.get('e') || CONFIG.defaultEvent || 'demo').toLowerCase();
const $ = (s) => document.querySelector(s);
const LS_CALM = 'hl.screen.calm', LS_VOL = 'hl.screen.vol', LS_MUTE = 'hl.screen.mute';
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* noop */ } } };
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const mqReduced = matchMedia('(prefers-reduced-motion: reduce)');
let calm = qs.get('calm') === '1' || ls.get(LS_CALM) === '1' || mqReduced.matches;
let autoLite = false;             // the page lightened itself because this computer could not keep up (never saved; the host can switch back with C)
const governor = new FrameGovernor();
const audio = new GameAudio();
audio.volume = Number(ls.get(LS_VOL) ?? 60) / 100;
audio.muted = qs.get('mute') === '1' || ls.get(LS_MUTE) === '1';

// ------------------------------------------------------------ layout (fixed 1920x1080 stage scaled to the window)
const stageEl = $('#stage');
function fit() {
  const s = Math.min(innerWidth / 1920, innerHeight / 1080);
  stageEl.style.transform = `translate(${-960 * s}px, ${-540 * s}px) scale(${s})`;
  sky.resize(); skyDirty = true;
}
let skyDirty = true;

// ------------------------------------------------------------ artwork (where the finished painting sits on the stage)
const ART = currentArtwork();
const FULL = ART.layout === 'full';
const PAINT = (() => {
  const aspect = ART.width / ART.height;
  if (FULL) {                                                   // cover the whole stage, never stretched (tiny crop at the edges)
    const h = Math.max(1080, 1920 / aspect), w = h * aspect;
    return { left: (1920 - w) / 2, top: (1080 - h) / 2, w, h };
  }
  const h = 940; return { left: (1920 - h * aspect) / 2, top: 70, w: h * aspect, h };
})();
{
  const c = $('#painting');                                      // one full-stage canvas; 2560 wide keeps the finished painting crisp
  c.width = 2560; c.height = 1440;
  Object.assign(c.style, { left: '0px', top: '0px', width: '1920px', height: '1080px' });
  document.body.classList.add('art-' + ART.layout);
  const credit = $('#credit');
  if (ART.credit) credit.innerHTML = ART.credit; else credit.hidden = true;
}

// ------------------------------------------------------------ state
let scene = null, layout = null, imgReady = false;
let anims = [];                   // per piece index: {p, from, to, t0, dur, glow:boolean}
let indexByNo = new Map();
let pieceInfo = [];               // per piece index: {no, owner, order}
let layoutSig = '';
let curGen = null, curMode = null;
let lastVersion = -1;
let first = true;
let net = 'connecting', fails = 0, lastOkAt = 0;
let latest = null;
const played = new Set();         // sound dedupe: `${gen}:${no}:${claimed_at}`
let finale = { shown: false, t0: 0, lift: 0, soundedFor: null };
const asm = { e: 0, from: 0, to: 0, t0: 0, dur: 0 };           // tiles separated (0) <-> assembled painting (1)
let quietUntil = 0;               // no "tile complete" chimes while the screen is just restoring state
let toastTimer = null;
// host remote control (set from state.screen)
let clockOffset = 0;                       // server time - local time, so countdowns/banners follow the SERVER clock
const srvNow = () => Date.now() + clockOffset;
let previewMode = false;                   // rehearsal: show the finished painting without touching real progress
let replayCount = null, replayUntil = 0, replayTimer = null;
let bannerId = null, bannerUntil = 0;
let timerState = null;
let spot = null;                           // {no, until, id, t0}
const particles = [], rings = [];
const motes = Array.from({ length: 26 }, () => ({ x: Math.random() * 1920, y: Math.random() * 1080, v: 4 + Math.random() * 9, s: 0.8 + Math.random() * 1.4, ph: Math.random() * 6.28, a: 0.15 + Math.random() * 0.3 }));

const sky = new Sky($('#sky'), { reduced: calm });
const fx = $('#fx').getContext('2d');

// ------------------------------------------------------------ painting load
const img = new Image();
img.decoding = 'async';
img.onload = () => { imgReady = true; if (layout) buildScene(); };   // must NOT rebuild `anims` - state may already be applied
img.onerror = () => showBanner('画作图片载入失败，请刷新页面。');
img.src = ART.src;

function buildScene() {
  scene = new PuzzleScene({ canvas: $('#painting'), image: img, layout, calm });
  scene.onTileDone = onTileDone;
  scene.setAssemble(asm.e);
}

function pieceSig(s) {
  return s.groups.map((g) => `${g.id}:${g.name}:${g.color}`).join('|') + '#' + [...s.pieces].sort((a, b) => a.no - b.no).map((p) => `${p.no}${p.owner}`).join(',');
}
function setupPieces(s) {
  const pcs = [...s.pieces].sort((a, b) => a.no - b.no);
  pieceInfo = pcs.map((p) => ({ no: p.no, owner: p.owner, order: 0 }));
  indexByNo = new Map(pieceInfo.map((p, i) => [p.no, i]));
  anims = pieceInfo.map(() => ({ p: 0, from: 0, to: 0, t0: 0, dur: 0, glow: false, key: null }));
  layout = buildLayout(s.groups, pieceInfo, { aspect: ART.width / ART.height, paint: PAINT, seed: 'screen' });
  if (imgReady) buildScene();
  layoutSig = pieceSig(s);
}

function onTileDone(def) {
  if (performance.now() < quietUntil) return;
  if (!audio.tileDone()) soundBlockedHint();
  const p = scene.cellScreenPos(def.cells[0].no);
  const t = layout.tiles.find((x) => x.id === def.id);
  if (t) rings.push({ x: p.x, y: p.y, t0: performance.now(), life: 1500, r1: 260 });
}

// ------------------------------------------------------------ assembly (tiles slide together)
function startAssembly(delayMs) {
  asm.from = asm.e; asm.to = 1; asm.t0 = performance.now() + delayMs; asm.dur = calm ? 1800 : 4400;
}
function startDisassembly() {
  asm.from = asm.e; asm.to = 0; asm.t0 = performance.now(); asm.dur = calm ? 700 : 1500;
}

// ------------------------------------------------------------ applying server state
function applyState(s) {
  latest = s;
  if (!s.ok) { showNoEvent(s); return; }
  hideBanner('noevent');
  clockOffset = Date.parse(s.server_time) - Date.now();
  previewMode = !!(s.screen && s.screen.preview);
  // A different puzzle (pieces / owners / groups changed) is rebuilt instantly.
  // A new generation with the SAME puzzle (admin reset) keeps the animation state so lit areas fade out gently.
  const layoutChanged = first || pieceSig(s) !== layoutSig;
  if (layoutChanged) setupPieces(s);
  const instant = first || layoutChanged;
  if (instant) quietUntil = performance.now() + 2500;
  curGen = s.generation; curMode = s.mode;

  const serverNow = Date.parse(s.server_time);
  const now = performance.now();
  let startedSomething = false;
  const replaying = now < replayUntil;               // a host-triggered replay owns the animation state for a moment
  for (const p of s.pieces) {
    const i = indexByNo.get(p.no); const a = anims[i];
    pieceInfo[i].order = p.order || 0;
    if (replaying) continue;
    const lit = previewMode || p.status === 'claimed';
    if (lit) {
      const key = `${s.generation}:${p.no}:${p.claimed_at}`;
      if (a.to !== 1 || a.key !== key) {
        if (instant) { a.p = 1; a.from = 1; a.to = 1; a.dur = 0; a.key = key; played.add(key); }
        else if (a.to !== 1) {
          const fresh = serverNow - Date.parse(p.claimed_at) < 9000;     // older than 9s => silent catch-up (e.g. after reconnect)
          a.from = a.p; a.to = 1; a.t0 = now; a.dur = calm ? 1300 : 2200; a.glow = !calm; a.key = key;
          startedSomething = true;
          if (!played.has(key)) {
            played.add(key);
            if (fresh) { announce(p, s); if (!audio.chime(p.order || 1)) soundBlockedHint(); burst(p.no, a.dur); }
          }
        } else a.key = key;
      }
    } else if (a.to !== 0) {
      a.from = a.p; a.to = 0; a.t0 = now; a.dur = instant ? 0 : 1500; a.glow = false; a.key = null;
      if (instant) a.p = 0;
      startedSomething = true;
    }
  }

  // progress panel: total + one chip per group
  $('#p-claimed').textContent = s.claimed;
  $('#p-total').textContent = s.total;
  $('#p-groups').innerHTML = s.groups.map((g) => `<span class="gchip${g.claimed >= g.needed && g.needed ? ' full' : ''}" style="--c:${g.color}"><i></i>${g.id} ${g.claimed}/${g.needed}</span>`).join('');
  statusNote(s);

  // completion: tiles slide together, then the finale
  const realComplete = s.total > 0 && s.claimed >= s.total;
  const complete = realComplete || previewMode;
  const fkey = realComplete ? `${s.generation}` : `${s.generation}:preview`;
  if (!replaying) {
    if (complete && !finale.shown) {
      finale.shown = true;
      if (instant) { asm.e = asm.from = asm.to = 1; asm.dur = 0; finale.t0 = now - 20000; finale.lift = 1; finale.soundedFor = fkey; }
      else {
        const delay = startedSomething ? 2900 : 700;      // let the last piece finish glowing first
        startAssembly(delay);
        finale.t0 = asm.t0 + asm.dur;                     // verse + glow follow once the seams close
        if (finale.soundedFor !== fkey) {
          finale.soundedFor = fkey;
          setTimeout(() => { if (!audio.assemble()) soundBlockedHint(); }, delay);
          setTimeout(() => { if (!audio.finale()) soundBlockedHint(); }, delay + asm.dur - 600);
        }
      }
    } else if (!complete && finale.shown) {
      finale.shown = false; finale.t0 = now; finale.soundedFor = null; startDisassembly();
    }
  } else {
    clearTimeout(replayTimer);                      // reconcile with the newest server state once the replay is over
    replayTimer = setTimeout(() => applyState(latest), Math.max(50, replayUntil - now + 100));
  }
  first = false; skyDirty = true;
  applyScreen(s.screen || {}, instant);
}

// ------------------------------------------------------------ host remote control
function applyScreen(sc, initial) {
  const now = srvNow();
  // announcement banner
  const b = sc.banner;
  if (b && Date.parse(b.until) > now) {
    if (bannerId !== b.id) {
      bannerId = b.id; bannerUntil = Date.parse(b.until);
      $('#host-banner-text').textContent = b.text;
      requestAnimationFrame(() => $('#host-banner').classList.add('on'));
    } else bannerUntil = Date.parse(b.until);
  } else if (!b && bannerId !== null) { bannerId = null; bannerUntil = 0; $('#host-banner').classList.remove('on'); }
  // countdown timer
  timerState = sc.timer ? { ...sc.timer, ends: Date.parse(sc.timer.ends_at) } : null;
  // spotlight on one piece
  if (sc.spotlight && Date.parse(sc.spotlight.until) > now) {
    if (!spot || spot.id !== sc.spotlight.id) spot = { no: sc.spotlight.piece_no, id: sc.spotlight.id, until: Date.parse(sc.spotlight.until), t0: performance.now() };
  } else spot = null;
  // rehearsal chip
  $('#preview-chip').hidden = !previewMode;
  // replay request
  const r = sc.replay || 0;
  if (replayCount === null) replayCount = r;
  else if (r !== replayCount) { replayCount = r; if (!initial) replay(); }
}

/** Host pressed "replay": tiles part again, lit corners fade, then come back one by one (with the bells) and re-assemble. */
function replay() {
  const now = performance.now();
  const lit = anims.map((a, i) => ({ a, i })).filter((x) => x.a.to === 1).sort((x, y) => (pieceInfo[x.i].order || 0) - (pieceInfo[y.i].order || 0));
  if (!lit.length) return;
  const gap = calm ? 500 : 900;
  const wasAssembled = finale.shown;
  const apart = wasAssembled ? (calm ? 900 : 1700) : 0;
  replayUntil = now + apart + 1100 + lit.length * gap + (wasAssembled ? (calm ? 3500 : 7500) : 2200);
  quietUntil = replayUntil + 500;
  if (wasAssembled) { startDisassembly(); finale.shown = false; finale.t0 = now; }
  lit.forEach(({ a }) => { a.from = a.p; a.to = 0; a.t0 = now + apart; a.dur = 900; a.glow = false; });
  lit.forEach(({ a, i }, k) => setTimeout(() => {
    const t = performance.now();
    a.from = a.p; a.to = 1; a.t0 = t; a.dur = calm ? 1300 : 2200; a.glow = !calm;
    burst(pieceInfo[i].no, a.dur);
    if (!audio.chime(k + 1)) soundBlockedHint();
  }, apart + 1100 + k * gap));
  if (wasAssembled) setTimeout(() => {
    finale.shown = true; startAssembly(500); finale.t0 = asm.t0 + asm.dur;
    if (!audio.assemble()) soundBlockedHint();
    setTimeout(() => { if (!audio.finale()) soundBlockedHint(); }, 500 + asm.dur - 600);
  }, apart + 1100 + lit.length * gap + 900);
}

function tickHostWidgets() {
  const now = srvNow();
  if (bannerId !== null && bannerUntil && now > bannerUntil) { $('#host-banner').classList.remove('on'); bannerUntil = 0; }
  const tEl = $('#timer');
  if (timerState && now < timerState.ends + 15000) {
    const left = Math.max(0, Math.ceil((timerState.ends - now) / 1000));
    tEl.hidden = false;
    $('#t-label').textContent = left === 0 ? '时间到' : (timerState.label || '');
    $('#t-time').textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
    $('#t-bar').style.transform = `scaleX(${Math.max(0, Math.min(1, (timerState.ends - now) / (timerState.total_s * 1000)))})`;
    tEl.classList.toggle('low', left <= 60);
  } else tEl.hidden = true;
}
setInterval(tickHostWidgets, 250);

function statusNote(s) {
  const n = $('#status-note');
  let t = '';
  if (s.status === 'lobby') t = '等待活动开始 …';
  else if (s.status === 'paused') t = '活动暂停中';
  else if (s.status === 'ended' && s.claimed < s.total) t = '活动已结束';
  n.textContent = t; n.classList.toggle('on', !!t);
}

function announce(p, s) {
  if (!p.by) return;
  const info = layout && layout.cellByNo.get(p.no);
  const t = $('#toast');
  t.textContent = `✦ ${p.by} 点亮了 ${info ? info.cell.label : '一块拼图'}`;
  t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 6000);
}

/** ripple + faint motes of light at the cell that is lighting up */
function burst(no, dur) {
  if (!scene) return;
  const pos = scene.cellScreenPos(no);
  rings.push({ x: pos.x, y: pos.y, t0: performance.now(), life: calm ? 900 : 1700, r1: 150 });
  if (calm) return;
  const n = 22;
  for (let k = 0; k < n; k++) {
    const delay = (k / n) * dur * 0.8;
    setTimeout(() => {
      const p = scene.cellScreenPos(no), ang = Math.random() * 6.283, R = (20 + 120 * (delay / dur + 0.15)) * (0.4 + Math.random() * 0.6);
      particles.push({ x: p.x + Math.cos(ang) * R, y: p.y + Math.sin(ang) * R * 0.8, vx: (Math.random() - 0.5) * 10, vy: -(8 + Math.random() * 16),
        life: 1800 + Math.random() * 1400, age: 0, s: 1.2 + Math.random() * 1.8 });
    }, delay);
  }
}

// ------------------------------------------------------------ frame loop
let lastSky = 0, lastFrame = performance.now(), lastLift = -1;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(100, now - lastFrame); lastFrame = now;
  if (!calm && governor.sample(now, document.hidden)) {            // sustained < 20 fps: switch to the light drawing BEFORE the room sees it stutter
    autoLite = true; setCalm(true, false); renderNetText();
    console.warn('[screen] this computer cannot keep up (< 20 fps): calm drawing switched on automatically');
  }

  // piece animations
  for (let i = 0; i < anims.length; i++) {
    const a = anims[i];
    let g = 0;
    if (a.dur > 0 && a.p !== a.to) {
      const u = Math.min(1, Math.max(0, (now - a.t0) / a.dur));
      a.p = a.from + (a.to - a.from) * (a.to === 1 ? easeOutCubic(u) : easeInOutSine(u));
      if (u >= 1) { a.p = a.to; a.dur = 0; }
      g = a.glow && a.to === 1 ? Math.pow(Math.sin(Math.PI * Math.min(1, u)), 1.3) : 0;
    }
    if (scene) scene.set(pieceInfo[i].no, a.p, g);
  }
  // tiles: separated <-> assembled
  if (asm.dur > 0 && asm.e !== asm.to) {
    const u = Math.min(1, Math.max(0, (now - asm.t0) / asm.dur));
    asm.e = asm.from + (asm.to - asm.from) * easeInOutCubic(u);
    if (u >= 1) { asm.e = asm.to; asm.dur = 0; }
  }
  if (scene) { scene.calm = calm; scene.setAssemble(asm.e); scene.frame(now); }

  // finale swell: sky lift + texts
  const claimed = latest && latest.ok ? latest.claimed : 0, total = latest && latest.ok ? latest.total : 1;
  const liftTarget = finale.shown ? easeInOutSine(Math.min(1, Math.max(0, (now - finale.t0) / (calm ? 2500 : 7000)))) : 0;
  finale.lift = liftTarget >= finale.lift ? liftTarget : Math.max(liftTarget, finale.lift - dt / 3000);   // swell slowly, recede slowly
  const lift = finale.lift;
  const tt = finale.shown ? now - finale.t0 : -1;
  document.body.classList.toggle('done', finale.shown && tt > 1200);
  $('#verse').classList.toggle('show', finale.shown && tt > (calm ? 200 : 1600));
  $('#explain').classList.toggle('show', finale.shown && tt > (calm ? 500 : 3200));
  if (FULL) { $('#scrim').style.opacity = Math.max(0, (asm.e - 0.85) / 0.15).toFixed(3); if (lift !== lastLift) $('#glow').style.opacity = (0.7 * lift).toFixed(3); }

  // sky behind the tiles: ~30fps (1fps when calm); the finished painting covers it, so it idles then
  const skyEvery = asm.e >= 1 ? 2000 : calm ? 1000 : 50;       // (stars twinkle over seconds - 20 fps is indistinguishable from 30)
  if (now - lastSky > skyEvery || skyDirty || lift !== lastLift) {
    lastLift = lift;
    sky.reduced = calm;
    sky.draw(now / 1000, { warmth: total ? claimed / total : 0, lift });
    lastSky = now; skyDirty = false;
  }

  // particles + motes (skipped entirely when calm)
  fx.clearRect(0, 0, 1920, 1080);
  fx.globalCompositeOperation = 'lighter';
  for (let i = rings.length - 1; i >= 0; i--) {                       // expanding ripple at a lit cell / completed tile
    const r = rings[i], u = (now - r.t0) / r.life;
    if (u >= 1) { rings.splice(i, 1); continue; }
    const e = easeOutCubic(u), a = Math.pow(1 - u, 1.4);
    fx.strokeStyle = `rgba(255,232,186,${0.75 * a})`; fx.lineWidth = 3 * (1 - u) + 1;
    fx.beginPath(); fx.arc(r.x, r.y, 14 + r.r1 * e, 0, 6.283); fx.stroke();
  }
  if (!calm) {
    for (const m of motes) {
      m.y -= m.v * dt / 1000; m.x += Math.sin(now / 3000 + m.ph) * 4 * dt / 1000;
      if (m.y < -10) { m.y = 1090; m.x = Math.random() * 1920; }
      fx.fillStyle = `rgba(255,224,170,${m.a * (0.6 + 0.4 * Math.sin(now / 1800 + m.ph)) * (0.4 + 0.6 * (claimed / Math.max(1, total)))})`;
      fx.beginPath(); fx.arc(m.x, m.y, m.s, 0, 6.283); fx.fill();
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]; p.age += dt;
      if (p.age >= p.life) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt / 1000; p.y += p.vy * dt / 1000;
      const a = Math.pow(1 - p.age / p.life, 1.6) * Math.min(1, p.age / 250);
      fx.fillStyle = `rgba(255,232,190,${0.16 * a})`; fx.beginPath(); fx.arc(p.x, p.y, p.s * 4, 0, 6.283); fx.fill();
      fx.fillStyle = `rgba(255,244,214,${0.85 * a})`; fx.beginPath(); fx.arc(p.x, p.y, p.s, 0, 6.283); fx.fill();
    }
  }
  fx.globalCompositeOperation = 'source-over';

  // host spotlight: a soft warm ring on one piece (static when "calm")
  if (spot && scene) {
    const remaining = (spot.until - srvNow()) / 1000;
    if (remaining <= 0 || !layout.cellByNo.has(spot.no)) spot = null;
    else {
      const t = (now - spot.t0) / 1000, pos = scene.cellScreenPos(spot.no), cx = pos.x, cy = pos.y;
      const k = Math.min(1, t / 0.7) * Math.min(1, remaining / 1.5);
      const pulse = calm ? 0 : Math.sin(t * 2.2);
      fx.globalCompositeOperation = 'lighter';
      const rg = fx.createRadialGradient(cx, cy, 0, cx, cy, 210 + 24 * pulse);
      rg.addColorStop(0, `rgba(255,224,170,${0.30 * k})`); rg.addColorStop(1, 'rgba(255,224,170,0)');
      fx.fillStyle = rg; fx.beginPath(); fx.arc(cx, cy, 240, 0, 6.283); fx.fill();
      fx.strokeStyle = `rgba(255,236,196,${0.85 * k})`; fx.lineWidth = 3;
      fx.beginPath(); fx.arc(cx, cy, 74 + 8 * pulse, 0, 6.283); fx.stroke();
      fx.strokeStyle = `rgba(255,236,196,${0.35 * k})`; fx.lineWidth = 1.5;
      fx.beginPath(); fx.arc(cx, cy, 104 + 12 * pulse, 0, 6.283); fx.stroke();
      fx.globalCompositeOperation = 'source-over';
    }
  }
}

// ------------------------------------------------------------ sync loop (polling is the source of truth)
function setNet(v) {
  if (net === v) return;
  net = v;
  $('#netchip').dataset.state = v;
  $('#hud').classList.toggle('pinned', v === 'down');
  if (v === 'down') showBanner('网络连接中断，正在重新连接… 画面可能不是最新状态', 'net');
  else hideBanner('net');
  renderNetText();
}
function renderNetText() {
  const t = $('#nettext');
  if (net === 'ok') t.textContent = '已同步 ' + new Date(lastOkAt).toLocaleTimeString('zh-CN', { hour12: false });
  else if (net === 'down') t.textContent = '同步中断';
  else t.textContent = '连接中';
  if (autoLite) t.textContent += ' · 已自动简化动画';
}
const banners = new Map();
function showBanner(text, key = 'x') { banners.set(key, text); paintBanner(); }
function hideBanner(key) { banners.delete(key); paintBanner(); }
function paintBanner() {
  const b = $('#banner');
  const t = [...banners.values()][0];
  b.hidden = !t; if (t) b.textContent = t;
}
function showNoEvent(s) {
  showBanner(s.error === 'NO_EVENT' ? '游戏尚未初始化 — 请在 Admin 页面初始化 Demo' : '后端未就绪', 'noevent');
}

async function poll() {
  let delay = document.hidden ? 3000 : 1000;
  const t0 = performance.now();
  try {
    const s = await api.state(EVENT, { timeoutMs: 4500 });
    delay = Math.min(6000, Math.max(delay, 2 * (performance.now() - t0)));     // a slow server is never asked faster than it can answer
    const wasDown = net === 'down';
    fails = 0; lastOkAt = Date.now(); setNet('ok'); hideBanner('backend'); renderNetText();
    if (wasDown || s.version !== lastVersion || !s.ok || first) { lastVersion = s.version ?? -1; applyState(s); }
  } catch (e) {
    fails++;
    if (e instanceof ApiError) { showBanner('后端尚未就绪（数据库未部署或配置错误）', 'backend'); }
    if (fails >= 2) setNet('down');
    delay = Math.min(8000, 1000 * Math.pow(1.6, Math.min(fails, 6)));
  }
  setTimeout(poll, delay * (0.9 + Math.random() * 0.2));             // +-10 %: two screens (or a screen and a rehearsal) never stay in lock-step
}

// heartbeat so the admin can see this screen is in sync
const screenId = (() => { let id = ls.get('hl.screen.id'); if (!id) { id = 'scr-' + Math.random().toString(36).slice(2, 10); ls.set('hl.screen.id', id); } return id; })();
setInterval(() => {
  if (!latest || !latest.ok) return;
  api.heartbeat(EVENT, screenId, lastVersion, anims.filter((a) => a.p >= 1).length, net === 'ok' ? 'ok' : 'down').catch(() => {});
}, 6000);

// ------------------------------------------------------------ audio / HUD / veil
function soundBlockedHint() { if (!audio.muted) $('#audiochip').hidden = false; }
audio.onstate = (st) => { $('#audiochip').hidden = st === 'running' || audio.muted; };
async function enableSound() {
  const ok = await audio.unlock();
  $('#audiochip').hidden = ok || audio.muted;
  return ok;
}
function startShow(withSound) {
  $('#veil').classList.add('gone');
  setTimeout(() => { $('#veil').style.display = 'none'; }, 1500);
  if (withSound) enableSound().then((ok) => { if (ok) audio.chime(1); });
  else { audio.setMuted(true); syncSoundBtn(); }
}
$('#start-sound').addEventListener('click', (e) => { e.stopPropagation(); startShow(true); });
$('#start-silent').addEventListener('click', (e) => { e.stopPropagation(); startShow(false); });
document.addEventListener('pointerdown', () => { if (audio.blocked && !audio.muted && $('#veil').classList.contains('gone')) enableSound(); }, { passive: true });

function syncSoundBtn() {
  const b = $('#btn-sound'); b.textContent = audio.muted ? '🔇' : '🔊'; b.setAttribute('aria-pressed', String(audio.muted));
  $('#volume').value = Math.round(audio.volume * 100);
}
$('#btn-sound').addEventListener('click', async () => {
  audio.setMuted(!audio.muted); ls.set(LS_MUTE, audio.muted ? '1' : '0'); syncSoundBtn();
  if (!audio.muted) enableSound();
});
$('#volume').addEventListener('input', (e) => { audio.setVolume(e.target.value / 100); ls.set(LS_VOL, e.target.value); if (audio.muted) { audio.setMuted(false); ls.set(LS_MUTE, '0'); } syncSoundBtn(); });
function setCalm(v, persist = true) {
  if (persist) { ls.set(LS_CALM, v ? '1' : '0'); autoLite = false; governor.reset(performance.now()); }   // the host's own choice wins; the governor then watches again
  calm = v; document.body.classList.toggle('calm', v); $('#btn-calm').setAttribute('aria-pressed', String(v)); sky.reduced = v; skyDirty = true; if (scene) scene.calm = v; }
$('#btn-calm').addEventListener('click', () => setCalm(!calm));
const toggleFull = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(() => {}); };
$('#btn-full').addEventListener('click', toggleFull);
addEventListener('keydown', (e) => {
  if (e.target && e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'f') toggleFull();
  else if (k === 'm') $('#btn-sound').click();
  else if (k === 'c') setCalm(!calm);
  else if ((k === 'enter' || k === ' ') && !$('#veil').classList.contains('gone')) startShow(true);
});
mqReduced.addEventListener && mqReduced.addEventListener('change', (e) => { if (e.matches) setCalm(true); });

// cursor / HUD auto-hide when idle (presentation mode)
let idleTimer; const wake = () => { document.body.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => document.body.classList.add('idle'), 4000); };
addEventListener('mousemove', wake); addEventListener('keydown', wake); wake();

// ------------------------------------------------------------ boot
addEventListener('resize', fit);
fit(); setCalm(calm); syncSoundBtn();
keepAwake();                                       // the projector laptop must not dim, sleep or start a screen saver during the show
requestAnimationFrame(frame);
poll();
if (qs.get('autostart') === '1') startShow(qs.get('mute') !== '1');

// debugging / test hooks (read-only views)
window.__screen = {
  get net() { return net; }, get gen() { return curGen; }, get version() { return lastVersion; },
  get lit() { return anims.filter((a) => a.p >= 1).length; }, get progress() { return anims.map((a) => +a.p.toFixed(3)); },
  get assembled() { return +asm.e.toFixed(3); }, get tiles() { return layout ? layout.tiles.map((t) => [t.id, t.cells.length]) : []; },
  get finale() { return { shown: finale.shown }; }, get calm() { return calm; },
  get played() { return [...played]; }, get audioState() { return audio.ctx ? audio.ctx.state : 'none'; },
  get preview() { return previewMode; }, get spot() { return spot && { no: spot.no }; }, get banner() { return bannerId; },
  get timer() { return timerState && { label: timerState.label }; },
  audio,
};
