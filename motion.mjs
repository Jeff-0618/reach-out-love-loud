// World coordinates are explanatory, not a measured floor plan.
export const START_POSITIONS = [[-4,1],[-2.8,-2.5],[-1.4,2.6],[.6,-2.5],[3.3,-.1],[-3.9,3.1],[1.2,3.1],[3.7,2.8]];
export const OBSTACLES = [
  {x:-2.1,z:.2,w:1.25,d:.7,h:.65},
  {x:.5,z:-.1,w:.75,d:1.9,h:1.05},
  {x:2.8,z:1.6,w:1.35,d:.6,h:.55}
];
const CLEARANCE = .42;
export function blocked(x,z) {
  return OBSTACLES.some(b => Math.abs(x-b.x)<b.w/2+CLEARANCE && Math.abs(z-b.z)<b.d/2+CLEARANCE);
}
function clearSegment(a,b) {
  const length = Math.hypot(b[0]-a[0],b[1]-a[1]);
  return Array.from({length:Math.ceil(length/.08)+1},(_,i,all) => i).every(i => {
    const t=i/Math.max(1,Math.ceil(length/.08)); return !blocked(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t);
  });
}
// Small deterministic navigation grid; routes avoid the padded obstacle bounds.
export function routeBetween(start,end) {
  if(clearSegment(start,end)) return [start,end];
  const nodes = [];
  for(let x=-4.5;x<=4.5;x+=.5) for(let z=-3.5;z<=3.5;z+=.5) if(!blocked(x,z)) nodes.push([x,z]);
  const nearest = point => nodes.reduce((best,node,i) => Math.hypot(node[0]-point[0],node[1]-point[1]) < Math.hypot(nodes[best][0]-point[0],nodes[best][1]-point[1]) && clearSegment(point,node) ? i : best, nodes.findIndex(n => clearSegment(point,n)));
  const from=nearest(start), to=nearest(end);
  const queue=[from], parent=new Map([[from,null]]);
  while(queue.length) {
    const at=queue.shift(); if(at===to) break;
    nodes.forEach((node,i) => {
      if(parent.has(i)||Math.hypot(node[0]-nodes[at][0],node[1]-nodes[at][1])>.72||!clearSegment(nodes[at],node)) return;
      parent.set(i,at); queue.push(i);
    });
  }
  if(!parent.has(to)) throw new Error('No clear demonstration route.');
  const route=[end]; for(let at=to;at!==null;at=parent.get(at)) route.unshift(nodes[at]); route.unshift(start);
  // Remove unnecessary grid turns while retaining obstacle clearance.
  const simplified=[route[0]]; let i=0;
  while(i<route.length-1) { let j=route.length-1; while(j>i+1&&!clearSegment(route[i],route[j]))j--; simplified.push(route[j]); i=j; }
  return simplified;
}
export function routePoint(route,t) {
  const lengths=route.slice(1).map((p,i)=>Math.hypot(p[0]-route[i][0],p[1]-route[i][1]));
  let distance=Math.max(0,Math.min(1,t))*lengths.reduce((a,b)=>a+b,0);
  for(let i=0;i<lengths.length;i++) {
    if(distance<=lengths[i]||i===lengths.length-1) { const f=lengths[i] ? distance/lengths[i] : 1; return [route[i][0]+(route[i+1][0]-route[i][0])*f,route[i][1]+(route[i+1][1]-route[i][1])*f]; }
    distance-=lengths[i];
  }
  return route.at(-1);
}
export function relayMotion(step) {
  const positions=START_POSITIONS.map(p=>[...p]);
  let action=null;
  for(let s=1;s<=step;s++) {
    const mover=s===1?1:s===9?0:s-1;
    const target=s===1?positions[0]:s===8?positions[0]:s===9?[4.05,-2.55]:positions[s];
    const end=s===9?target:[target[0]+(mover%2 ? .48 : -.48),target[1]+.48];
    action={mover,route:routeBetween(positions[mover],end)};
    positions[mover]=end;
  }
  return {positions,action};
}
