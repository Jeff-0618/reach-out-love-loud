export const GROUPS = ['A', 'B', 'C', 'D'];
export const COLORS = ['#f38b9c', '#89bfff', '#f1ce78', '#c5a2f3'];
export const COLOR_NAMES = ['红', '蓝', '金', '紫'];

// Every target piece appears exactly once, in the hands of another group.
export function makeAssignments() {
  const counts = [0, 0, 0, 0];
  const offsets = [2, 1, 3, 1, 2, 3, 1];
  return GROUPS.flatMap((group, g) => offsets.map((offset, i) => {
    const target = (g + offset) % GROUPS.length;
    return { id: `${group}${i + 1}`, group, number: i + 1,
      piece: `${GROUPS[target]}${++counts[target]}`, pieceGroup: GROUPS[target] };
  }));
}
export const ASSIGNMENTS = makeAssignments();
// Multiplication by 9 permutes 0..27, preserving exactly seven stars per group.
export const STARS = Array.from({length: 28}, (_, i) => {
  const index = (i * 9) % 28;
  const groupIndex = Math.floor(index / 7);
  return { group: GROUPS[groupIndex], groupIndex, number: index % 7 + 1 };
});
export function holderOf(piece) { return ASSIGNMENTS.find(person => person.piece === piece); }
export function roundsFor(capacity) {
  if (![1, 2, 3].includes(capacity)) throw new RangeError('Capacity must be 1, 2, or 3.');
  return Array.from({length: Math.ceil(4 / capacity)}, (_, i) => GROUPS.slice(i * capacity, (i + 1) * capacity));
}

export const LOST_STEPS = [
  { holder: 0, guide: 0, visible: [0], title: '起点：只有 0 号看得见', text: '0 号持白板笔；1–7 号蒙眼，随机分散站在有障碍物的房间内。' },
  { holder: 1, guide: 0, visible: [0], title: '0 号引导 1 号取笔', text: '0 号用声音引导蒙眼的 1 号来到自己身边，接过白板笔。此刻 1 号仍然蒙眼。' },
  { holder: 2, guide: 0, visible: [1], title: '笔到 2 号，1 号重见光', text: '0 号引导 1 号把笔送给 2 号。传笔后，1 号摘眼罩，0 号戴上眼罩。0 号从帮助者变成需要帮助的人。' },
  { holder: 3, guide: 1, visible: [1, 2], title: '1 号引导，2 号传笔', text: '看得见的 1 号引导蒙眼的 2 号，把笔送给 3 号。传笔后，2 号摘眼罩。' },
  { holder: 4, guide: 2, visible: [1, 2, 3], title: '2 号引导，3 号传笔', text: '看得见的 2 号引导蒙眼的 3 号，把笔送给 4 号。传笔后，3 号摘眼罩。' },
  { holder: 5, guide: 3, visible: [1, 2, 3, 4], title: '3 号引导，4 号传笔', text: '看得见的 3 号引导蒙眼的 4 号，把笔送给 5 号。传笔后，4 号摘眼罩。' },
  { holder: 6, guide: 4, visible: [1, 2, 3, 4, 5], title: '4 号引导，5 号传笔', text: '看得见的 4 号引导蒙眼的 5 号，把笔送给 6 号。传笔后，5 号摘眼罩。' },
  { holder: 7, guide: 5, visible: [1, 2, 3, 4, 5, 6], title: '5 号引导，6 号传笔', text: '看得见的 5 号引导蒙眼的 6 号，把笔送给 7 号。传笔后，6 号摘眼罩。' },
  { holder: 0, guide: 6, visible: [1, 2, 3, 4, 5, 6, 7], title: '把笔送回最初帮助的人', text: '6 号引导蒙眼的 7 号，把笔送回仍然蒙眼的 0 号。传笔后，7 号摘眼罩。' },
  { holder: 0, guide: 7, visible: [1, 2, 3, 4, 5, 6, 7], title: '7 号带领 0 号完成白板任务', text: '0 号继续蒙眼。7 号用声音引导 0 号来到白板并完成任务，让帮助回到最初帮助别人的人身上。白板题目待团队确认。' }
];
