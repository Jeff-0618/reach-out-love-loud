import * as THREE from './vendor/three.module.js';
import {STARS,COLORS,LOST_STEPS} from './model.mjs';
import {START_POSITIONS,OBSTACLES,relayMotion,routePoint} from './motion.mjs';

const gold=0xf1d39c;
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const material=(color,extra={})=>new THREE.MeshStandardMaterial({color,roughness:.83,...extra});
function mesh(geometry,mat,parent,x=0,y=0,z=0) {
  const object=new THREE.Mesh(geometry,mat); object.position.set(x,y,z); parent.add(object); return object;
}
function textSprite(text,color='#f1d39c',size=1) {
  const numeric=/^\d$/.test(text),width=numeric?96:256;
  const canvas=document.createElement('canvas'); canvas.width=width;canvas.height=96;
  const ctx=canvas.getContext('2d'); ctx.fillStyle='#20192de8';ctx.beginPath();ctx.roundRect(4,4,width-8,88,20);ctx.fill();
  ctx.strokeStyle=color;ctx.lineWidth=3;ctx.stroke();ctx.fillStyle=color;ctx.font=`600 ${numeric?64:46}px system-ui, sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,width/2,51);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,depthTest:false,transparent:true}));sprite.scale.set(size,size*96/width,1);return sprite;
}
function starShape(radius=.22) {
  const shape=new THREE.Shape();for(let i=0;i<10;i++){const r=i%2?radius*.44:radius;const a=i*Math.PI/5-Math.PI/2;const x=Math.cos(a)*r,y=-Math.sin(a)*r;i?shape.lineTo(x,y):shape.moveTo(x,y);}shape.closePath();return shape;
}
function glowTexture() {
  const canvas=document.createElement('canvas');canvas.width=128;canvas.height=128;const ctx=canvas.getContext('2d');
  const glow=ctx.createRadialGradient(64,64,2,64,64,64);glow.addColorStop(0,'#ffd69ebb');glow.addColorStop(.2,'#eab06344');glow.addColorStop(1,'#c77e2400');ctx.fillStyle=glow;ctx.fillRect(0,0,128,128);return new THREE.CanvasTexture(canvas);
}
class RoomView {
  constructor(root,kind) {
    this.root=root;this.kind=kind;this.theta=.35;this.phi=.82;this.radius=14.8;this.active=false;this.dirty=true;this.lastTime=0;
    this.scene=new THREE.Scene();this.scene.background=new THREE.Color(kind==='dark'?'#110e18':'#221b2a');
    this.camera=new THREE.PerspectiveCamera(43,1,.1,70);
    this.renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'low-power'});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.5));this.renderer.outputColorSpace=THREE.SRGBColorSpace;
    this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.15;
    const canvas=this.renderer.domElement;canvas.setAttribute('aria-label',kind==='dark'?'可转动视角的 Darkness 三维房间，点星星取得线索':'可转动视角的 Lost 三维房间，配合下方步骤观察传笔');canvas.setAttribute('role','img');canvas.tabIndex=0;
    root.append(canvas);root.dataset.renderer='webgl';this.canvas=canvas;
    this.scene.add(new THREE.HemisphereLight(0xe3b785,0x352440,kind==='dark'?.34:.95));
    const rim=new THREE.DirectionalLight(0xb997d5,kind==='dark'?.16:.55);rim.position.set(1,6,4);this.scene.add(rim);
    this.world=new THREE.Group();this.scene.add(this.world);this.makeRoom();this.cameraPosition();
    this.resizeObserver=new ResizeObserver(()=>this.resize());this.resizeObserver.observe(root);
    this.observer=new IntersectionObserver(entries=>{this.active=entries[0].isIntersecting;this.invalidate();},{rootMargin:'150px'});this.observer.observe(root);
    document.addEventListener('visibilitychange',()=>{this.lastTime=0;if(!document.hidden)this.invalidate();});
    let start=null,dragged=false;
    canvas.addEventListener('pointerdown',event=>{start={x:event.clientX,y:event.clientY,theta:this.theta,phi:this.phi};dragged=false;});
    canvas.addEventListener('pointermove',event=>{if(!start)return;const dx=event.clientX-start.x,dy=event.clientY-start.y;if(Math.hypot(dx,dy)>6)dragged=true;this.theta=start.theta-dx*.008;if(event.pointerType==='mouse')this.phi=Math.max(.2,Math.min(1.2,start.phi+dy*.006));this.cameraPosition();});
    canvas.addEventListener('pointerup',event=>{if(start&&!dragged)this.pick?.(event);start=null;});
    canvas.addEventListener('pointercancel',()=>{start=null;});
    canvas.addEventListener('pointerleave',()=>{start=null;});
    canvas.addEventListener('keydown',event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();this.rotate(event.key==='ArrowLeft'?-.25:.25);}if(event.key==='Home'){event.preventDefault();this.reset();}});
    this.resize();this.render();
  }
  makeRoom() {
    const floor=mesh(new THREE.BoxGeometry(10,.16,8.5),material(this.kind==='dark'?0x241c2c:0x49364b),this.world,0,-.1,0);
    const edge=new THREE.BoxHelper(floor,this.kind==='dark'?0x57415e:0x9d765f);this.world.add(edge);
    this.walls=[];
    for(const [x,z,w,d] of [[0,-4.2,10,.1],[-5,0,.1,8.5],[5,0,.1,8.5]]){
      const wall=mesh(new THREE.BoxGeometry(w,2.9,d),material(this.kind==='dark'?0x302137:0x705267,{transparent:true,opacity:.55}),this.world,x,1.38,z);this.walls.push(wall);
    }
    const grid=new THREE.GridHelper(10,10,0x65506d,0x49364e);grid.position.y=.004;grid.material.transparent=true;grid.material.opacity=this.kind==='dark'?.1:.3;this.world.add(grid);
    const lampMaterial=material(0xffd290,{emissive:0xffb757,emissiveIntensity:2});
    for(const [x,z] of [[-4.65,-3.8],[4.6,3.75]]){
      mesh(new THREE.CylinderGeometry(.09,.13,.13,12),material(0x695343),this.world,x,.06,z);
      mesh(new THREE.SphereGeometry(this.kind==='dark'?.04:.07,10,8),lampMaterial,this.world,x,.16,z);
      const light=new THREE.PointLight(0xffbf76,this.kind==='dark'?1.2:4.8,7,2);light.position.set(x,.3,z);this.world.add(light);
      const glow=new THREE.Sprite(new THREE.SpriteMaterial({map:glowTexture(),transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,opacity:this.kind==='dark'?.28:.6}));glow.position.set(x,.17,z);glow.scale.setScalar(this.kind==='dark'?.65:1.2);this.world.add(glow);
    }
    const caption=textSprite(this.kind==='dark'?'DARKNESS':'LOST','#e7c18c',2);caption.position.set(0,.04,4.45);this.world.add(caption);
  }
  cameraPosition() {
    this.camera.position.set(this.radius*Math.sin(this.theta)*Math.sin(this.phi),this.radius*Math.cos(this.phi)+.5,this.radius*Math.cos(this.theta)*Math.sin(this.phi));this.camera.lookAt(0,.45,0);
    this.walls[0].visible=this.camera.position.z>0;this.walls[1].visible=this.camera.position.x>0;this.walls[2].visible=this.camera.position.x<0;
    this.fitCamera();this.root.dataset.camera=`${this.theta.toFixed(2)},${this.phi.toFixed(2)}`;this.invalidate();
  }
  rotate(amount){this.theta+=amount;this.cameraPosition();}
  reset(){this.theta=.35;this.phi=.82;this.radius=14.8;this.cameraPosition();}
  top(){this.theta=0;this.phi=.12;this.cameraPosition();}
  fitCamera(){this.camera.zoom=1;this.camera.updateProjectionMatrix();this.camera.updateMatrixWorld();let extent=1;for(const x of [-5.2,5.2])for(const y of [-.2,3])for(const z of [-4.4,4.65]){const point=new THREE.Vector3(x,y,z).project(this.camera);extent=Math.max(extent,Math.abs(point.x),Math.abs(point.y));}this.camera.zoom=.94/extent;this.camera.updateProjectionMatrix();}
  resize(){const w=this.root.clientWidth,h=this.root.clientHeight;if(!w||!h)return;this.renderer.setSize(w,h,false);this.camera.aspect=w/h;this.fitCamera();this.invalidate();}
  invalidate(){this.dirty=true;if(!this.frame&&!document.hidden)this.frame=requestAnimationFrame(time=>this.tick(time));}
  tick(time){this.frame=null;if(document.hidden)return;if(!this.active){this.lastTime=0;return;}const dt=this.lastTime?Math.min(50,time-this.lastTime):0;this.lastTime=time;const wasMoving=this.elapsed<2000;const moving=this.animate?.(dt)||false;if(this.dirty||moving||wasMoving){this.render();this.dirty=false;}if(moving)this.frame=requestAnimationFrame(t=>this.tick(t));}
  render(){this.renderer.render(this.scene,this.camera);}
}
class DarknessView extends RoomView {
  constructor(root,onPick){super(root,'dark');this.onPick=onPick;this.stars=[];this.hits=[];this.ray=new THREE.Raycaster();this.pointer=new THREE.Vector2();
    const geometry=new THREE.ExtrudeGeometry(starShape(),{depth:.07,bevelEnabled:true,bevelSize:.025,bevelThickness:.02,bevelSegments:1,steps:1});
    STARS.forEach((star,i)=>{
      const group=new THREE.Group();const color=COLORS[star.groupIndex];
      const object=mesh(geometry,material(color,{emissive:color,emissiveIntensity:.45,metalness:.15,roughness:.45}),group);
      const row=Math.floor(i/7),x=(i%7-3)*1.18;
      group.position.set(x,row<2?1+row*1.15:.09,row<2?-3.72:(row-2)*2.65-.4);object.userData={...star};
      if(row>=2)object.rotation.x=-Math.PI/2;
      const label=textSprite(star.group+star.number,color,.65);label.position.y=row<2?-.4:.4;group.add(label);
      this.world.add(group);this.stars.push({group,object,star,label});this.hits.push(object);
    });
    this.render();
  }
  pick(event){const r=this.canvas.getBoundingClientRect();this.pointer.set((event.clientX-r.left)/r.width*2-1,-(event.clientY-r.top)/r.height*2+1);this.ray.setFromCamera(this.pointer,this.camera);const hit=this.ray.intersectObjects(this.hits).find(h=>h.object.visible);if(hit){this.onPick(hit.object.userData.group,hit.object.userData.number);return;}let closest=null,distance=24;this.stars.filter(s=>s.object.visible).forEach(s=>{const p=s.object.getWorldPosition(new THREE.Vector3()).project(this.camera);const d=Math.hypot((p.x+1)*r.width/2-(event.clientX-r.left),(-p.y+1)*r.height/2-(event.clientY-r.top));if(p.z<1&&d<distance){closest=s;distance=d;}});if(closest)this.onPick(closest.star.group,closest.star.number);}
  update(group,found){this.stars.forEach(item=>{const selected=item.star.group===group&&found.has(item.star.number);item.object.visible=!selected;item.label.material.opacity=selected?.25:1;item.group.scale.setScalar(item.star.group===group?1.13:1);});this.root.dataset.found=String(found.size);this.invalidate();}
}
function character(number,parent){
  const group=new THREE.Group();parent.add(group);const clothing=material(0x9476aa);const skin=material(0xe7c19f);const dark=material(0x21162a);
  mesh(new THREE.CapsuleGeometry(.2,.37,4,10),clothing,group,0,.67,0);mesh(new THREE.SphereGeometry(.2,12,10),skin,group,0,1.2,0);
  const blindfold=mesh(new THREE.BoxGeometry(.41,.09,.36),dark,group,0,1.23,.02);
  const limbs=[];for(const side of [-1,1]){const leg=mesh(new THREE.CapsuleGeometry(.075,.3,3,8),dark,group,side*.12,.24,0);const arm=mesh(new THREE.CapsuleGeometry(.065,.3,3,8),clothing,group,side*.3,.73,0);limbs.push(leg,arm);}
  const label=textSprite(String(number),'#f1d39c',.82);label.position.y=1.87;group.add(label);
  const pen=new THREE.Group();pen.position.set(.4,.78,.18);mesh(new THREE.CylinderGeometry(.035,.035,.57,8),material(0xffdc89,{emissive:0xd4a559,emissiveIntensity:.3}),pen);mesh(new THREE.CylinderGeometry(.043,.043,.15,8),dark,pen,0,.24,0);group.add(pen);
  return {group,clothing,blindfold,limbs,pen};
}
class LostView extends RoomView {
  constructor(root){super(root,'lost');this.people=Array.from({length:8},(_,i)=>character(i,this.world));this.step=0;this.elapsed=2000;this.motion=relayMotion(0);
    for(const o of OBSTACLES){mesh(new THREE.BoxGeometry(o.w,o.h,o.d),material(0x8b6b85),this.world,o.x,o.h/2,o.z);}
    const board=mesh(new THREE.BoxGeometry(2,.05,1.3),material(0xf0e3da),this.world,3.4,1.7,-4.05);board.rotation.x=Math.PI/2;
    const title=textSprite('白板示意','#f1d39c',1.3);title.position.set(3.4,2.65,-3.95);this.world.add(title);
    this.drawing=mesh(new THREE.ShapeGeometry(starShape(.32)),new THREE.MeshBasicMaterial({color:0xb98a49,side:THREE.DoubleSide}),this.world,3.4,1.7,-4.0);this.drawing.visible=false;
    this.guideRing=mesh(new THREE.TorusGeometry(.36,.025,6,36),new THREE.MeshBasicMaterial({color:gold}),this.world);this.guideRing.rotation.x=-Math.PI/2;
    this.voice=new THREE.Line(new THREE.BufferGeometry(),new THREE.LineDashedMaterial({color:gold,dashSize:.15,gapSize:.12,transparent:true,opacity:.65}));this.world.add(this.voice);
    this.update(0,false);this.animate(0);this.render();
  }
  update(step,animate=true){this.step=step;this.motion=relayMotion(step);this.previous=relayMotion(Math.max(0,step-1));this.elapsed=animate&&!reduced()&&step>0?0:2000;this.root.dataset.step=String(step+1);this.root.dataset.penHolder=String(LOST_STEPS[step].holder);this.invalidate();}
  animate(dt){if(!this.people)return false;this.elapsed=Math.min(2000,this.elapsed+dt);const t=this.elapsed/2000;const ease=t*t*(3-2*t);const state=LOST_STEPS[this.step];const visible=t<.98?LOST_STEPS[Math.max(0,this.step-1)].visible:state.visible;
    this.people.forEach((person,i)=>{let p=this.motion.positions[i];if(this.motion.action?.mover===i&&t<1)p=routePoint(this.motion.action.route,ease);person.group.position.set(p[0],0,p[1]);person.blindfold.visible=!visible.includes(i);person.clothing.color.setHex(visible.includes(i)?gold:0x9476aa);person.pen.visible=i===(t<.98?LOST_STEPS[Math.max(0,this.step-1)].holder:state.holder);const walking=this.motion.action?.mover===i&&t<1;person.limbs.forEach((limb,j)=>limb.rotation.x=walking?Math.sin(t*Math.PI*10+(j%2)*Math.PI)*.35:0);if(walking){const next=routePoint(this.motion.action.route,Math.min(1,ease+.01));person.group.rotation.y=Math.atan2(next[0]-p[0],next[1]-p[1]);}else person.group.rotation.y=0;});
    const guide=this.people[state.guide].group.position;this.guideRing.position.set(guide.x,.025,guide.z);
    const target=this.people[this.motion.action?.mover??state.holder].group.position;
    this.voice.geometry.dispose();this.voice.geometry=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(guide.x,1,guide.z),new THREE.Vector3(target.x,1,target.z)]);this.voice.computeLineDistances();this.voice.visible=this.step>0;
    this.drawing.visible=this.step===9&&t===1;this.root.dataset.animation=t===1?'settled':'walking';return t<1;
  }
}
function controls(view,prefix){
  document.getElementById(`${prefix}-camera-left`).addEventListener('click',()=>view.rotate(-.32));
  document.getElementById(`${prefix}-camera-right`).addEventListener('click',()=>view.rotate(.32));
  document.getElementById(`${prefix}-camera-top`).addEventListener('click',()=>view.top());
  document.getElementById(`${prefix}-camera-reset`).addEventListener('click',()=>view.reset());
}
export function createRooms(onPickStar,onReady,onFailure){
  const views={dark:null,lost:null};
  for(const prefix of ['dark','lost']){
    const root=document.getElementById(prefix+'-scene');
    try{views[prefix]=prefix==='dark'?new DarknessView(root,onPickStar):new LostView(root);controls(views[prefix],prefix);onReady(prefix);}
    catch(error){root.querySelector('canvas')?.remove();root.dataset.renderer='fallback';onFailure(prefix);console.info('3D room unavailable; text and diagram remain available.',error.message);}
  }
  return views;
}
