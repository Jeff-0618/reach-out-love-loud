import { GROUPS, COLORS, COLOR_NAMES, ASSIGNMENTS, STARS, holderOf, roundsFor, LOST_STEPS } from './model.mjs';

const $ = id => document.getElementById(id);
let currentGroup = 'A';
let currentPerson = 'A1';
let rooms3d = null;
const found = Object.fromEntries(GROUPS.map(g => [g, new Set()]));
const collected = new Set();
const exchangePhase = new Map();
const TASK = '互相介绍名字，并分享一个让你想到圣诞的词。';
const pieceMarkup = id => `<span class="piece" style="--piece-color:${COLORS[GROUPS.indexOf(id[0])]}">${id}</span>`;

function renderGroupPickers() {
  for (const target of ['reg-groups', 'dark-groups', 'search-groups']) {
    $(target).replaceChildren(...GROUPS.map((g, i) => {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = `${g} 组 · ${COLOR_NAMES[i]}`;
      button.style.setProperty('--group-color', COLORS[i]);
      button.setAttribute('aria-pressed', String(g === currentGroup));
      button.addEventListener('click', () => selectGroup(g));
      return button;
    }));
  }
}
function selectGroup(group) {
  currentGroup = group; currentPerson = `${group}1`;
  renderGroupPickers(); renderPeople(); renderStars(); renderSearchSelect(); renderExchange(); renderPuzzle();
}
function renderPeople() {
  $('people').replaceChildren(...ASSIGNMENTS.filter(p => p.group === currentGroup).map(p => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'person-card';
    button.style.setProperty('--person-color', COLORS[GROUPS.indexOf(currentGroup)]);
    button.innerHTML = `<b>${p.id}</b><span>手上保管</span>${pieceMarkup(p.piece)}`;
    button.setAttribute('aria-label', `${p.id}，保管 ${p.piece} 拼图，查看人物关系`);
    button.setAttribute('aria-pressed', String(p.id === currentPerson));
    button.addEventListener('click', () => { currentPerson = p.id; renderPeople(); renderSearchSelect(); renderExchange(); });
    return button;
  }));
  const person = ASSIGNMENTS.find(p => p.id === currentPerson);
  const holder = holderOf(currentPerson);
  $('person-detail').innerHTML = `<h3>以 ${person.id} 为例</h3><p>我在 ${person.group} 组，手上却是 ${pieceMarkup(person.piece)}，要留给需要它的人。</p><p>我需要的 ${pieceMarkup(person.id)} 在 <strong>${holder.id}</strong> 手上。最后一关，我会根据线索去找他。</p>`;
}
function renderRounds() {
  const capacity = Number($('capacity').value);
  const rounds = roundsFor(capacity);
  $('rounds').textContent = rounds.map((r, i) => `第 ${i + 1} 轮：${r.join('、')} 组`).join('；')
    + (capacity === 2 ? '。推荐方案，每轮约 5 分钟（含换场），需实测。' : '。轮次仅作示意，时间与场地承载需重新测试。');
}
$('capacity').addEventListener('change', renderRounds);
function pickStar(group,number) {
  const groupIndex=GROUPS.indexOf(currentGroup);
  if(group!==currentGroup){$('star-message').textContent=`这是 ${group} 组的星星，留给他们。请继续寻找 ${currentGroup} 组${COLOR_NAMES[groupIndex]}色星星。`;return;}
  if(found[group].has(number))return;
  found[group].add(number);
  renderStars(`已展开 ${group}${number} 的线索：寻找 ${holderOf(`${group}${number}`).id}。纸条留到 Search & Light 使用。`);
}
function renderStars(message = '') {
  const groupIndex = GROUPS.indexOf(currentGroup);
  $('star-instruction').textContent = `你是 ${currentGroup} 组 / 寻找 7 颗${COLOR_NAMES[groupIndex]}色星星`;
  $('stars').replaceChildren(...STARS.map(({group, groupIndex: gIndex, number}) => {
    const button = document.createElement('button');
    const selected = group === currentGroup && found[group].has(number);
    button.type = 'button'; button.className = 'star'; button.dataset.group = group;
    button.style.setProperty('--star-color', COLORS[gIndex]);
    button.innerHTML = `${selected ? '✓' : '★'}<small>${group}${number}</small>`;
    button.disabled = selected;
    button.setAttribute('aria-label', `${COLOR_NAMES[gIndex]}色 ${group}${number} 星星${selected ? '，已找到' : ''}`);
    button.addEventListener('click', () => pickStar(group,number));
    return button;
  }));
  const count = found[currentGroup].size;
  $('star-status').textContent = `已找到 ${count} / 7`;
  $('star-progress').value = count;
  $('star-message').textContent = count === 7 ? '7 张线索已找齐！带着纸条进入最后一关；现在还不交换拼图。' : (message || '点选本组星星，展开对应的人物线索。');
  $('clues').innerHTML = [...found[currentGroup]].sort((a,b) => a - b).map(n => `<div class="clue-card"><b>${currentGroup}${n}：寻找 ${holderOf(`${currentGroup}${n}`).id}</b><p>示范任务：${TASK}</p><p>完成后领取 ${currentGroup}${n} 拼图。</p></div>`).join('');
  rooms3d?.dark?.update(currentGroup,found[currentGroup]);
}
$('reset-stars').addEventListener('click', () => { found[currentGroup].clear(); renderStars(); });

let lostStep = 0;
let playback = null;
const positions = [[55,160],[130,72],[202,270],[282,68],[390,158],[92,294],[327,293],[446,286]];
function drawLost() {
  const step = LOST_STEPS[lostStep];
  const points = positions.map((p, i) => i === 0 && lostStep === 9 ? [447,99] : p);
  const guide = points[step.guide]; const holder = points[step.holder];
  $('lost-room').innerHTML = `<defs><radialGradient id="roomWarm"><stop stop-color="#b87f42" stop-opacity=".22"/><stop offset="1" stop-color="#b87f42" stop-opacity="0"/></radialGradient></defs><rect x="2" y="2" width="516" height="346" rx="12" fill="#2b2330" stroke="#7b605c"/><circle cx="55" cy="20" r="150" fill="url(#roomWarm)"/><circle cx="470" cy="330" r="150" fill="url(#roomWarm)"/><circle cx="60" cy="17" r="5" fill="#f2c686"/><circle cx="469" cy="332" r="5" fill="#f2c686"/><text x="20" y="32" font-size="12" fill="#e1c197">LOST · 昏暗暖光，比 Darkness 稍亮</text><rect x="485" y="58" width="22" height="154" rx="3" fill="#ded2da"/><text x="495" y="134" text-anchor="middle" font-size="12" fill="#382b43" transform="rotate(90 495 134)">白板</text>${[[117,171,61,27],[277,143,29,73],[359,233,49,22]].map(([x,y,w,h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="#6a536b" stroke="#9f819c"/><text x="${x+w/2}" y="${y+h/2+4}" font-size="11" text-anchor="middle" fill="#e6d6ea">障碍</text>`).join('')}${lostStep > 0 ? `<path d="M${guide.join(' ')} L${holder.join(' ')}" stroke="#f4d69c" stroke-width="2" stroke-dasharray="6 5" opacity=".8"/>` : ''}${points.map(([x,y],i) => {
    const visible = step.visible.includes(i); const isGuide = i === step.guide; const isHolder = i === step.holder;
    return `<g transform="translate(${x} ${y})">${isGuide ? '<circle r="28" fill="none" stroke="#f4d69c" stroke-width="2"/>' : ''}<circle r="21" fill="${visible ? '#f1d39c' : '#897299'}" stroke="#bfa7cd"/><text y="7" text-anchor="middle" fill="${visible ? '#302139' : '#fff6ff'}" font-size="18" font-weight="600">${i}</text>${visible ? '' : '<rect x="-16" y="-14" width="32" height="7" rx="3" fill="#241a2d"/>'}${isHolder ? '<rect x="24" y="-20" width="5" height="24" rx="1" fill="#ffe09a"/>' : ''}${isGuide ? '<text y="42" text-anchor="middle" font-size="12" fill="#ffe0a5">引导者</text>' : ''}</g>`;
  }).join('')}`;
  $('lost-room').setAttribute('aria-label', `Lost 第 ${lostStep + 1} 步：${step.title}。持笔者 ${step.holder} 号，引导者 ${step.guide} 号。看得见：${step.visible.join('、')} 号；其他角色蒙眼。`);
  $('lost-counter').textContent = `${lostStep + 1} / ${LOST_STEPS.length}`;
  $('lost-step-title').textContent = step.title; $('lost-step-text').textContent = step.text;
  rooms3d?.lost?.update(lostStep);
  $('lost-prev').disabled = lostStep === 0; $('lost-next').disabled = lostStep === LOST_STEPS.length - 1;
  $('step-dots').replaceChildren(...LOST_STEPS.map((s, i) => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = String(i + 1);
    button.setAttribute('aria-label', `步骤 ${i + 1}：${s.title}`); button.setAttribute('aria-pressed', String(i === lostStep));
    button.addEventListener('click', () => { stopPlayback(); lostStep = i; drawLost(); }); return button;
  }));
}
function stopPlayback() { if (playback !== null) clearInterval(playback); playback = null; $('lost-play').textContent = '自动播放'; $('lost-play').setAttribute('aria-pressed','false'); }
$('lost-prev').addEventListener('click', () => { stopPlayback(); lostStep = Math.max(0,lostStep-1); drawLost(); });
$('lost-next').addEventListener('click', () => { stopPlayback(); lostStep = Math.min(9,lostStep+1); drawLost(); });
$('lost-reset').addEventListener('click', () => { stopPlayback(); lostStep = 0; drawLost(); });
$('lost-play').addEventListener('click', () => {
  if (playback !== null) { stopPlayback(); return; }
  if (lostStep === 9) lostStep = 0;
  drawLost(); $('lost-play').textContent = '暂停'; $('lost-play').setAttribute('aria-pressed','true');
  playback = setInterval(() => { lostStep = Math.min(9,lostStep+1); drawLost(); if (lostStep === 9) stopPlayback(); }, 2600);
});
document.addEventListener('visibilitychange', () => { if (document.hidden) stopPlayback(); });

function renderSearchSelect() {
  $('search-person').replaceChildren(...Array.from({length:7},(_,i) => {
    const option = document.createElement('option'); option.value = `${currentGroup}${i+1}`;
    option.textContent = `${currentGroup}${i+1}${collected.has(option.value) ? ' · 已归位' : ''}`; return option;
  }));
  $('search-person').value = currentPerson;
}
$('search-person').addEventListener('change', () => { currentPerson = $('search-person').value; renderPeople(); renderExchange(); });
function renderExchange() {
  const person = ASSIGNMENTS.find(p => p.id === currentPerson); const holder = holderOf(currentPerson);
  const phase = collected.has(currentPerson) ? 3 : (exchangePhase.get(currentPerson) || 0);
  const stories = [
    ['带着纸条出发',`我是 ${currentPerson}，要寻找 ${holder.id}`,`我保管的是 ${person.piece}，而我需要的 ${currentPerson} 在 ${holder.id} 手上。${found[currentGroup].has(person.number) ? '这张线索已在 Darkness 中找到。' : '这里提供一张示范线索，可独立体验最后一关。'}`],
    ['找到人物',`找到 ${holder.id}，开始互动`,`示范任务：${TASK} 双方愿意参与后再进行；此时尚未领取拼图。`],
    ['完成互动',`现在可以领取 ${currentPerson}`,`${holder.id} 把一直保管的 ${currentPerson} 交给我。我把它带回 ${currentGroup} 组白板归位。`],
    ['拼图归位',`${currentPerson} 已回到 ${currentGroup} 组`,`画作又多了一块。我仍要把手上的 ${person.piece} 交给来寻找它的人；每个人都需要彼此。`]
  ];
  const story = stories[phase];
  $('exchange-story').innerHTML = `<span class="phase">${phase+1} / 4 · ${story[0]}</span><h3>${story[1]}</h3><p>${story[2]}</p><span class="token">${phase === 3 ? '已归位' : '目标人物'}：${phase === 3 ? currentPerson : holder.id}</span>`;
  $('exchange-action').textContent = ['寻找 '+holder.id,'双方同意，完成示范互动','领取 '+currentPerson+' 并归位','本块已归位 · 请选择另一位'][phase];
  $('exchange-action').disabled = phase === 3;
  $('exchange-explain').textContent = `${currentPerson} 找 ${holder.id} 领 ${currentPerson}，但 ${currentPerson} 手上的 ${person.piece} 要交给 ${person.piece} 对应的参与者。人物关系串成一张互相需要的网络。`;
}
$('exchange-action').addEventListener('click', () => {
  if (collected.has(currentPerson)) return;
  const phase = Math.min(3,(exchangePhase.get(currentPerson)||0)+1); exchangePhase.set(currentPerson,phase);
  if (phase === 3) { collected.add(currentPerson); renderSearchSelect(); renderPuzzle(); }
  renderExchange();
});
function renderPuzzle() {
  $('puzzle-covers').innerHTML = Array.from({length:7},(_,n) => GROUPS.map(g => `<div class="cover${collected.has(g+(n+1)) ? ' open' : ''}">${g}${n+1}</div>`).join('')).join('');
  $('puzzle-count').textContent = `${collected.size} / 28 块`;
  $('final-art').setAttribute('aria-label', `${collected.size === 28 ? '完整的' : '逐步揭晓的'}紫金色画作，Reach Out Love Loud，${collected.size} / 28 块拼图已归位。我们爱，因为神先爱我们。约翰一书 4:19。`);
  $('puzzle-groups').innerHTML = GROUPS.map((g,i) => `<div style="--group-color:${COLORS[i]}"><b>${g} 组</b><span>${[...collected].filter(id => id.startsWith(g)).length} / 7 块</span></div>`).join('');
  const finished = GROUPS.filter(g => [...collected].filter(id => id.startsWith(g)).length === 7);
  $('final-status').textContent = collected.size === 28 ? 'Mission completed！四组彼此成全，完整画作亮起来。' : `${finished.length} / 4 组完成。每一块归位，画作就多一点光。`;
  $('complete-group').textContent = `快速演示：补齐 ${currentGroup} 组`;
  $('complete-group').disabled = finished.includes(currentGroup); $('complete-all').disabled = collected.size === 28;
}
$('complete-group').addEventListener('click', () => { for(let i=1;i<=7;i++) collected.add(`${currentGroup}${i}`); renderPuzzle(); renderSearchSelect(); renderExchange(); });
$('complete-all').addEventListener('click', () => { ASSIGNMENTS.forEach(p => collected.add(p.id)); renderPuzzle(); renderSearchSelect(); renderExchange(); });
$('reset-puzzle').addEventListener('click', () => { collected.clear(); exchangePhase.clear(); renderPuzzle(); renderSearchSelect(); renderExchange(); });
selectGroup('A'); renderRounds(); drawLost();

function sceneMode(prefix,mode) {
  const canvas=$(prefix+'-3d'); const diagram=prefix==='dark'?$('dark-2d'):$('lost-room');
  canvas.hidden=mode!=='3d';diagram.toggleAttribute('hidden',mode!=='2d');
  document.querySelectorAll(`[data-view="${prefix}"]`).forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.mode===mode)));
  if(mode==='3d'){rooms3d?.[prefix]?.resize();rooms3d?.[prefix]?.invalidate();}
}
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>sceneMode(button.dataset.view,button.dataset.mode)));
import('./scene3d.mjs').then(({createRooms})=>{
  rooms3d=createRooms(pickStar,prefix=>{
    $(prefix+'-scene').querySelector('.scene-loading')?.remove();sceneMode(prefix,'3d');
  },prefix=>{
    sceneMode(prefix,'2d');const button=document.querySelector(`[data-view="${prefix}"][data-mode="3d"]`);button.disabled=true;button.textContent='此设备使用简图';
  });
  rooms3d.dark?.update(currentGroup,found[currentGroup]);rooms3d.lost?.update(lostStep,false);
}).catch(()=>{
  for(const prefix of ['dark','lost']){sceneMode(prefix,'2d');const button=document.querySelector(`[data-view="${prefix}"][data-mode="3d"]`);button.disabled=true;button.textContent='此设备使用简图';}
});
