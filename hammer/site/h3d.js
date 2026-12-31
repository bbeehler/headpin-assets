// Auto-rig a static A-pose character mesh (Headpin's models have no skeleton) so it can crouch, swing and slide.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

const H = 1.9;
const HARD=false; // every model is scaled to this height, feet at y=0, facing +z
// joint positions in model space (right side is -x)
const J = {
  hips:[0,0.98,0], spine:[0,1.18,0], chest:[0,1.38,0], neck:[0,1.58,0], head:[0,1.68,0],
  rSh:[-0.19,1.47,0], rEl:[-0.37,1.22,0], rWr:[-0.56,0.97,0],
  lSh:[0.19,1.47,0], lEl:[0.37,1.22,0], lWr:[0.56,0.97,0],
  rHip:[-0.1,0.95,0], rKn:[-0.1,0.52,0], rAn:[-0.1,0.09,0],
  lHip:[0.1,0.95,0], lKn:[0.1,0.52,0], lAn:[0.1,0.09,0],
};
const NAMES = ['hips','spine','chest','neck','head','rUp','rLo','rHand','lUp','lLo','lHand','rTh','rSh2','rFoot','lTh','lSh2','lFoot'];
const JOINT = {hips:'hips',spine:'spine',chest:'chest',neck:'neck',head:'head',rUp:'rSh',rLo:'rEl',rHand:'rWr',lUp:'lSh',lLo:'lEl',lHand:'lWr',rTh:'rHip',rSh2:'rKn',rFoot:'rAn',lTh:'lHip',lSh2:'lKn',lFoot:'lAn'};
const PARENT = {spine:'hips',chest:'spine',neck:'chest',head:'neck',rUp:'chest',rLo:'rUp',rHand:'rLo',lUp:'chest',lLo:'lUp',lHand:'lLo',rTh:'hips',rSh2:'rTh',rFoot:'rSh2',lTh:'hips',lSh2:'lTh',lFoot:'lSh2'};
const idx = n => NAMES.indexOf(n);
const sm = (a,b,x) => { const t=Math.max(0,Math.min(1,(x-a)/(b-a))); return t*t*(3-2*t); };

function weights(x,y,z,arms){
  // returns [[bone,w],...]
  const side = x<0 ? 'r':'l', dx=Math.abs(x);
  // arm: distance to the shoulder→wrist line
  const sh = arms[side+'Sh'], wr = arms[side+'Wr'];
  const ax=wr[0]-sh[0], ay=wr[1]-sh[1], L2=ax*ax+ay*ay;
  const t=((x-sh[0])*ax+(y-sh[1])*ay)/L2;
  const px=sh[0]+ax*t, py=sh[1]+ay*t, d=Math.hypot(x-px,y-py);
  if(t>-0.1 && t<1.45 && d<0.12 && y>0.6 && (dx>0.23 || (dx>0.17 && t>0.3))){
    const up=side+'Up', lo=side+'Lo', hand=side+'Hand';
    if(t<0.3){const w=sm(0.02,0.3,t)*sm(0.17,0.27,dx);return[['chest',1-w],[up,w]];}
    if(t<0.6){const w=sm(0.42,0.6,t);return[[up,1-w],[lo,w]];}
    if(t<1.0){const w=sm(0.88,1.02,t);return[[lo,1-w],[hand,w]];}
    return[[hand,1]];
  }
  if(y<1.0){
    const th=side+'Th', sh2=side+'Sh2', ft=side+'Foot';
    if(y>0.86){const w=sm(0.86,1.0,y);return[[th,1-w],['hips',w]];}
    if(y>0.47){const w=sm(0.47,0.57,y);return[[sh2,1-w],[th,w]];}
    if(y>0.06){const w=sm(0.06,0.13,y);return[[ft,1-w],[sh2,w]];}
    return[[ft,1]];
  }
  if(y<1.25){const w=sm(1.06,1.25,y);return[['hips',1-w],['spine',w]];}
  if(y<1.5){const w=sm(1.3,1.45,y);return[['spine',1-w],['chest',w]];}
  if(y<1.66){const w=sm(1.54,1.64,y);return[['chest',1-w],['neck',w]];}
  const w=sm(1.64,1.72,y);return[['neck',1-w],['head',w]];
}

function rig(gltfScene){
  gltfScene.updateMatrixWorld(true);
  const box=new THREE.Box3().setFromObject(gltfScene);
  const size=box.getSize(new THREE.Vector3()), k=H/size.y;
  const fix=new THREE.Matrix4().makeScale(k,k,k).premultiply(new THREE.Matrix4().makeTranslation(0,0,0));
  const off=new THREE.Vector3(-(box.min.x+box.max.x)/2*k, -box.min.y*k, -(box.min.z+box.max.z)/2*k);
  // bones
  const bones={};
  for(const n of NAMES){bones[n]=new THREE.Bone();bones[n].name=n;}
  for(const n of NAMES){
    const p=J[JOINT[n]], par=PARENT[n];
    if(!par){bones[n].position.set(...p);}
    else{const q=J[JOINT[par]];bones[n].position.set(p[0]-q[0],p[1]-q[1],p[2]-q[2]);}
    if(par)bones[par].add(bones[n]);
  }
  // find the real hand positions so the arm weights follow this model's pose
  const arms={rSh:J.rSh,lSh:J.lSh,rWr:J.rWr,lWr:J.lWr};
  const group=new THREE.Group();
  const meshes=[];
  gltfScene.traverse(o=>{if(o.isMesh)meshes.push(o);});
  let minX=1e9,maxX=-1e9,yAtMin=0,yAtMax=0;
  const geos=meshes.map(m=>{
    const g=m.geometry.clone();g.applyMatrix4(m.matrixWorld);g.scale(k,k,k);g.translate(off.x,off.y,off.z);
    const p=g.attributes.position;
    for(let i=0;i<p.count;i++){const x=p.getX(i),y=p.getY(i);if(y>0.6&&y<1.4){if(x<minX){minX=x;yAtMin=y;}if(x>maxX){maxX=x;yAtMax=y;}}}
    return g;
  });
  arms.rWr=[minX+0.06,yAtMin+0.04,0];arms.lWr=[maxX-0.06,yAtMax+0.04,0];
  J.rWr=arms.rWr;J.lWr=arms.lWr;J.rEl=[(J.rSh[0]+J.rWr[0])/2,(J.rSh[1]+J.rWr[1])/2,0];J.lEl=[(J.lSh[0]+J.lWr[0])/2,(J.lSh[1]+J.lWr[1])/2,0];
  for(const n of ['rLo','rHand','lLo','lHand']){const p=J[JOINT[n]],q=J[JOINT[PARENT[n]]];bones[n].position.set(p[0]-q[0],p[1]-q[1],p[2]-q[2]);}
  const skeleton=new THREE.Skeleton(NAMES.map(n=>bones[n]));
  meshes.forEach((m,mi)=>{
    const g=geos[mi],p=g.attributes.position,n=p.count;
    const si=new Uint16Array(n*4),sw=new Float32Array(n*4);
    for(let i=0;i<n;i++){
      let w=weights(p.getX(i),p.getY(i),p.getZ(i),arms).filter(a=>a[1]>0.001);
      if(HARD){w.sort((a,b)=>b[1]-a[1]);w=[[w[0][0],1]];}
      w.slice(0,4).forEach((a,j)=>{si[i*4+j]=idx(a[0]);sw[i*4+j]=a[1];});
    }
    g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(si,4));
    g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(sw,4));
    const tw=new Float32Array(n);
    for(let i=0;i<n;i++){const x=p.getX(i),y=p.getY(i);let a=0;for(let j=0;j<4;j++){const b=si[i*4+j];if(b===idx('spine')||b===idx('chest')||b===idx('hips'))a+=sw[i*4+j];}
      tw[i]=a*sm(1.0,1.06,y)*(1-sm(1.42,1.5,y))*(1-sm(0.2,0.3,Math.abs(x)));}
    g.setAttribute('tw',new THREE.Float32BufferAttribute(tw,1));
    const mat=Array.isArray(m.material)?m.material.map(x=>x.clone()):m.material.clone();
    const team={value:new THREE.Color(0xC8102E)};
    // the jacket look: a chest stripe and a shoulder yoke in trim colours (set by setLook from the store gear)
    const look={stripe:{value:0},trim:{value:new THREE.Color(0xffffff)},yoke:{value:0},yokeC:{value:new THREE.Color(0x0B2545)},sheen:{value:0},back:{value:BLANK},backOn:{value:0}};
    (Array.isArray(mat)?mat:[mat]).forEach(mm=>{mm.onBeforeCompile=sh=>{
      sh.uniforms.uTeam=team;sh.uniforms.uStripe=look.stripe;sh.uniforms.uTrim=look.trim;sh.uniforms.uYoke=look.yoke;sh.uniforms.uYokeC=look.yokeC;sh.uniforms.uSheen=look.sheen;sh.uniforms.uBack=look.back;sh.uniforms.uBackOn=look.backOn;
      sh.vertexShader='attribute float tw;\nvarying float vTw;\nvarying float vRy;\nvarying vec3 vOP;\nvarying float vNz;\n'+sh.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvTw=tw;vRy=position.y;vOP=position;vNz=normal.z;');
      sh.fragmentShader='uniform vec3 uTeam;uniform float uStripe;uniform vec3 uTrim;uniform float uYoke;uniform vec3 uYokeC;uniform float uSheen;uniform sampler2D uBack;uniform float uBackOn;\nvarying float vTw;\nvarying float vRy;\nvarying vec3 vOP;\nvarying float vNz;\n'+sh.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\nfloat lu=dot(diffuseColor.rgb,vec3(.3,.59,.11));vec3 jc=uTeam*(0.55+0.7*lu);'+
        'float band=smoothstep(1.205,1.215,vRy)*(1.0-smoothstep(1.265,1.275,vRy))*uStripe;jc=mix(jc,uTrim*(0.6+0.6*lu),band);'+
        'float band2=smoothstep(1.155,1.165,vRy)*(1.0-smoothstep(1.18,1.19,vRy))*step(1.5,uStripe);jc=mix(jc,uTrim*(0.6+0.6*lu),band2);'+
        'float yk=smoothstep(1.325,1.345,vRy)*uYoke;jc=mix(jc,uYokeC*(0.5+0.6*lu),yk);jc+=uSheen*0.12*lu;'+
        // the country patch on the upper back: its flag with the name under it
        'vec2 bu=vec2((0.135-vOP.x)/0.27,(vOP.y-1.15)/0.27);float onb=uBackOn*step(0.0,bu.x)*step(bu.x,1.0)*step(0.0,bu.y)*step(bu.y,1.0)*smoothstep(-0.15,-0.45,vNz);'+
        'vec4 bk=texture2D(uBack,bu);jc=mix(jc,bk.rgb*(0.7+0.45*lu),bk.a*onb);'+
        'diffuseColor.rgb=mix(diffuseColor.rgb,jc,vTw*0.92);');
    };mm.customProgramCacheKey=()=>'jersey3';});
    const sk=new THREE.SkinnedMesh(g,mat);sk.frustumCulled=false;sk.userData.team=team;sk.userData.look=look;
    if(mi===0)sk.add(bones.hips);
    sk.updateMatrixWorld(true);bones.hips.updateMatrixWorld(true);
    if(mi===0)skeleton.calculateInverses();
    sk.bind(skeleton,new THREE.Matrix4());
    group.add(sk);
  });
  return {group,bones,rest:Object.fromEntries(NAMES.map(n=>[n,bones[n].position.clone()]))};
}

// ---- poses (radians). Base = arms hanging down ----
const base={};
const POSES={
  stand:{...base},
  set:{hipsY:-0.42,hips:[0,0,0],spine:[0.45,0,0],chest:[0.2,0,0],neck:[-0.45,0,0],
    rTh:[-1.35,0,0.05],rSh2:[2.0,0,0],rFoot:[-0.6,0,0],lTh:[-1.25,0,-0.05],lSh2:[1.9,0,0],lFoot:[-0.6,0,0],
    rUp:[-0.55,0,0.5],rLo:[-0.25,0,0],lUp:[-0.35,0,-1.0],lLo:[-0.3,0,0]},
  back:{hipsY:-0.3,hips:[0,0,0],spine:[0.55,0,0],chest:[0.2,0,0],neck:[-0.55,0,0],
    rTh:[-1.1,0,0.05],rSh2:[1.6,0,0],rFoot:[-0.4,0,0],lTh:[-1.0,0,-0.05],lSh2:[1.5,0,0],lFoot:[-0.4,0,0],
    rUp:[0.55,0,0.4],rLo:[-0.1,0,0],lUp:[-0.35,0,-1.05],lLo:[-0.3,0,0]},
  slide:{hipsY:-0.62,hips:[0.15,0,0],spine:[0.75,0,0],chest:[0.2,0,0],neck:[-0.8,0,0],
    lTh:[-1.55,0,-0.08],lSh2:[2.05,0,0],lFoot:[-0.5,0,0],rTh:[0.8,0,0.1],rSh2:[0.25,0,0],rFoot:[0.9,0,0],
    rUp:[-1.25,0,0.45],rLo:[-0.05,0,0],lUp:[-0.6,0,-1.25],lLo:[-0.2,0,0]},
  ready:{hipsY:-0.05,spine:[0.25,0,0],chest:[0.1,0,0],neck:[-0.2,0,0],rTh:[-0.25,0,0.03],rSh2:[0.4,0,0],lTh:[-0.25,0,-0.03],lSh2:[0.4,0,0],
    rUp:[-0.65,0,0.35],rLo:[-0.45,0,0],lUp:[-0.75,0,-0.3],lLo:[-0.45,0,0]},
  sweep:{hipsY:-0.14,hips:[0.1,0,0],spine:[0.6,0,0],chest:[0.2,0,0],neck:[-0.5,0,0],rTh:[-0.55,0,0.05],rSh2:[0.8,0,0],lTh:[-0.55,0,-0.05],lSh2:[0.8,0,0],
    rUp:[-1.05,0,0.25],rLo:[-0.3,0,0],lUp:[-1.2,0,-0.2],lLo:[-0.25,0,0]},
  sweep2:{hipsY:-0.14,hips:[0.1,0,0],spine:[0.6,0.2,0],chest:[0.2,0.1,0],neck:[-0.5,-0.2,0],rTh:[-0.55,0,0.05],rSh2:[0.8,0,0],lTh:[-0.55,0,-0.05],lSh2:[0.8,0,0],
    rUp:[-0.7,0,0.25],rLo:[-0.5,0,0],lUp:[-0.85,0,-0.2],lLo:[-0.45,0,0]},
  skip:{hipsY:-0.36,spine:[0.35,0,0],chest:[0.1,0,0],neck:[-0.4,0,0],rTh:[-1.1,0,0.12],rSh2:[1.7,0,0],rFoot:[-0.5,0,0],lTh:[-1.1,0,-0.12],lSh2:[1.7,0,0],lFoot:[-0.5,0,0],
    rUp:[-1.0,0,0.35],rLo:[-0.4,0,0],lUp:[-0.7,0,-0.9],lLo:[-0.1,0,0]},
};
function applyPose(r,a,b,t){
  const A=POSES[a],B=POSES[b];
  for(const n of NAMES){
    const pa=A[n]||[0,0,0],pb=B[n]||[0,0,0];
    r.bones[n].rotation.set(pa[0]+(pb[0]-pa[0])*t,pa[1]+(pb[1]-pa[1])*t,pa[2]+(pb[2]-pa[2])*t);
  }
  const hy=(A.hipsY||0)+((B.hipsY||0)-(A.hipsY||0))*t;
  r.bones.hips.position.y=r.rest.hips.y+hy;
}

// ---------------- the 3D delivery scene ----------------
const HOGF=21.95,TEEF=28.35,BACK=30.18,HALF=2.375,HOUSE=1.83,HACK=-8.23,TEEN=-6.4,Y0=-10,LEN=42,SW=2*HALF+0.3,EDGE=SW+HALF+0.15;
let renderer,scene,camera,chars={},stoneG,broom,blob,marker,ok=false;const pool=[],parked=[];
function setTeam(st,t){st.userData.team=t;if(st.userData.rocks){st.userData.rocks[0].visible=t===0;st.userData.rocks[1].visible=t===1;}else st.userData.handle.material.color.setHex(COL[t]);}
const COL=[0xC8102E,0xF2C230];
// a see-through texture for jerseys with no country, and the flags picture shared with the arena
const BLANK=(()=>{const t=new THREE.DataTexture(new Uint8Array([0,0,0,0]),1,1);t.needsUpdate=true;return t;})();
let FLAGIMG=null;const flagWait=[];
function flagAtlas(){ // the flags picture, loaded once for the arena and the jerseys
  if(flagAtlas.tex)return flagAtlas.tex;
  const t=new THREE.TextureLoader().load((window.HFLAGS||'flags/')+'flags.jpg',tx=>{FLAGIMG=tx.image;flagWait.splice(0).forEach(f=>f());});t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;
  return flagAtlas.tex=t;
}
// the back of a jersey: the country's flag, and its name in big letters under it
function backTexture(c){
  const cv=document.createElement('canvas');cv.width=256;cv.height=256;const g=cv.getContext('2d'),t=new THREE.CanvasTexture(cv);t.colorSpace=THREE.SRGBColorSpace;
  const paint=()=>{g.clearRect(0,0,256,256);
    if(FLAGIMG){const col=c.i%10,row=Math.floor(c.i/10),fw=FLAGIMG.width/10,fh=FLAGIMG.height/8;
      g.fillStyle='rgba(255,255,255,.95)';g.fillRect(52,14,152,114);g.drawImage(FLAGIMG,col*fw+2,row*fh+2,fw-4,fh-4,56,18,144,106);}
    const nm=String(c.name||'').toUpperCase();let fs=58;g.font=`900 ${fs}px "Barlow Condensed",Impact,"Arial Narrow",sans-serif`;
    while(g.measureText(nm).width>236&&fs>22){fs-=2;g.font=`900 ${fs}px "Barlow Condensed",Impact,"Arial Narrow",sans-serif`;}
    g.textAlign='center';g.textBaseline='middle';g.lineJoin='round';g.lineWidth=7;g.strokeStyle='rgba(11,37,69,.85)';g.strokeText(nm,128,188);g.fillStyle=c.text||'#ffffff';g.fillText(nm,128,188);
    t.needsUpdate=true;};
  paint();if(!FLAGIMG){flagAtlas();flagWait.push(paint);}
  return t;
}
function sheetTexture(){
  const W=256,Hh=4096,c=document.createElement('canvas');c.width=W;c.height=Hh;const g=c.getContext('2d');
  const X=x=>(x+HALF)/(2*HALF)*W,Y=y=>Hh-(y-Y0)/LEN*Hh,S=W/(2*HALF);
  g.fillStyle='#F4F9FC';g.fillRect(0,0,W,Hh);
  for(let i=0;i<4000;i++){g.fillStyle='rgba(31,111,178,.06)';g.fillRect(Math.random()*W,Math.random()*Hh,1,1);}
  const ring=(y,r,col)=>{g.fillStyle=col;g.beginPath();g.arc(X(0),Y(y),r*S,0,7);g.fill();};
  for(const y of[TEEF,TEEN]){ring(y,HOUSE,'#1F6FB2');ring(y,1.22,'#F4F9FC');ring(y,0.61,'#C8102E');ring(y,0.15,'#F4F9FC');}
  const line=(y,col,w)=>{g.fillStyle=col;g.fillRect(0,Y(y)-w/2,W,w);};
  line(HOGF,'#C8102E',6);line(0,'#C8102E',6);line(TEEF,'#0B2545',2);line(TEEN,'#0B2545',2);line(BACK,'#0B2545',2);line(TEEN-HOUSE,'#0B2545',2);
  g.fillStyle='#9FB2C4';g.fillRect(X(0)-1,0,2,Hh);
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=8;return t;
}
function makeStone(){
  const g=new THREE.Group();
  const body=new THREE.Mesh(new THREE.CylinderGeometry(0.145,0.14,0.09,32),new THREE.MeshStandardMaterial({color:0x8A9BAD,roughness:.6}));body.position.y=0.045;
  const top=new THREE.Mesh(new THREE.CylinderGeometry(0.12,0.145,0.025,32),new THREE.MeshStandardMaterial({color:0xC3CFDB,roughness:.5}));top.position.y=0.1;
  const handle=new THREE.Mesh(new THREE.BoxGeometry(0.16,0.04,0.05),new THREE.MeshStandardMaterial({color:COL[0],roughness:.4}));handle.position.y=0.135;
  g.add(body,top,handle);g.userData.handle=handle;g.userData.proc=[body,top,handle];return g;
}
function makeBroom(){
  const g=new THREE.Group();
  const pole=new THREE.Mesh(new THREE.CylinderGeometry(0.014,0.014,1,8),new THREE.MeshStandardMaterial({color:0x0B2545}));pole.position.y=0.5;
  const head=new THREE.Mesh(new THREE.BoxGeometry(0.26,0.05,0.1),new THREE.MeshStandardMaterial({color:0x0B2545}));
  g.add(pole);g.userData.pole=pole;g.userData.head=head;return {g,head,pole};
}
async function init(canvas){
  renderer=new THREE.WebGLRenderer({canvas,antialias:true});
  renderer.setPixelRatio(Math.min(2,devicePixelRatio||1));
  scene=new THREE.Scene();scene.background=new THREE.Color(0x0B2545);scene.fog=new THREE.Fog(0x0B2545,45,80);
  camera=new THREE.PerspectiveCamera(46,1,0.05,120);
  scene.add(new THREE.HemisphereLight(0xffffff,0x5a7090,2.4));
  const d=new THREE.DirectionalLight(0xffffff,1.8);d.position.set(3,8,6);scene.add(d);
  const ice=new THREE.Mesh(new THREE.PlaneGeometry(2*HALF,LEN),new THREE.MeshStandardMaterial({map:sheetTexture(),roughness:.35,metalness:0}));
  ice.rotation.x=-Math.PI/2;ice.position.set(0,0,-(Y0+LEN/2));scene.add(ice);
  // a real club has several sheets side by side: one more on each side of yours
  for(const k of[-1,1]){const o=ice.clone();o.position.x=k*SW;scene.add(o);}
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(60,90),new THREE.MeshStandardMaterial({color:0x2b3440,roughness:.9}));floor.rotation.x=-Math.PI/2;floor.position.set(0,-0.02,-(Y0+LEN/2));scene.add(floor);
  const boardM=new THREE.MeshStandardMaterial({color:0x12305A});
  const simple=[];
  for(const s of[-1,1]){const b=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.22,LEN),boardM);b.position.set(s*(HALF+0.1),0.11,-(Y0+LEN/2));scene.add(b);simple.push(b);
  }
  const wall=new THREE.Mesh(new THREE.PlaneGeometry(12,4),new THREE.MeshStandardMaterial({color:0x1E3A5C}));wall.position.set(0,2,-(BACK+2.5));scene.add(wall);simple.push(wall);
  const ban=new THREE.Mesh(new THREE.PlaneGeometry(4,0.5),new THREE.MeshStandardMaterial({color:0xC8102E}));ban.position.set(0,2.6,-(BACK+2.45));scene.add(ban);simple.push(ban);
  loadArena(simple);
  const hackM=new THREE.MeshStandardMaterial({color:0x0B2545});
  for(const s of[-1,1]){const h=new THREE.Mesh(new THREE.BoxGeometry(0.16,0.05,0.2),hackM);h.position.set(s*0.12,0.025,-HACK);scene.add(h);}
  stoneG=makeStone();scene.add(stoneG);
  for(let i=0;i<16;i++){const p=makeStone();p.userData.handle.material=p.userData.handle.material.clone();p.visible=false;scene.add(p);pool.push(p);}
  for(let i=0;i<32;i++){const p=makeStone();p.userData.handle.material=p.userData.handle.material.clone();p.visible=false;scene.add(p);parked.push(p);}
  // the real rock model: a red and a yellow copy inside every stone
  Promise.all(['rock_red','rock_yellow'].map(n=>(window.HASSET||'')+'models/'+n+'.glb').map(u=>new Promise((res,rej)=>new GLTFLoader().load(u,g=>res(g.scene),undefined,rej)))).then(([red,yel])=>{
    for(const st of[stoneG,...pool,...parked]){const a=red.clone(true),b=yel.clone(true);st.add(a,b);st.userData.rocks=[a,b];st.userData.proc.forEach(m=>m.visible=false);setTeam(st,st.userData.team||0);}
  }).catch(()=>{});

  blob=new THREE.Mesh(new THREE.CircleGeometry(0.5,24),new THREE.MeshBasicMaterial({color:0x0B2545,transparent:true,opacity:.18}));blob.rotation.x=-Math.PI/2;blob.position.y=0.003;scene.add(blob);
  const mk=new THREE.Group();
  const mp=new THREE.Mesh(new THREE.CylinderGeometry(0.03,0.03,1.4,8),new THREE.MeshStandardMaterial({color:0x0B2545}));mp.position.y=0.7;
  const mh=new THREE.Mesh(new THREE.BoxGeometry(0.4,0.12,0.16),new THREE.MeshStandardMaterial({color:0xC8102E,emissive:0x400008}));mh.position.y=0.06;
  mk.add(mp,mh);scene.add(mk);marker=mk;
  ok=true;
}
// the arena pieces from Meshy: boards along both sides, stands behind them, lights overhead, the end wall behind the far house
let lights=null;
function loadArena(simple){
  buildStands();buildRoof();
  const L=new GLTFLoader(),get=u=>new Promise((res,rej)=>L.load((window.HASSET||'')+'models/'+u+'.glb',g=>{let m=null;g.scene.traverse(o=>{if(o.isMesh&&!m)m=o;});res(m);},undefined,rej));
  Promise.all(['boards','light','wall'].map(get)).then(([bd,li,wa])=>{
    const inst=(m,list)=>{const im=new THREE.InstancedMesh(m.geometry,m.material,list.length),o=new THREE.Object3D();
      list.forEach((t,i)=>{o.position.set(t[0],t[1],t[2]);o.rotation.set(0,t[3],0);o.scale.setScalar(t[4]);o.updateMatrix();im.setMatrixAt(i,o.matrix);});im.frustumCulled=false;scene.add(im);return im;};
    // boards: a divider between every pair of sheets and along the outside edges
    const lines=[-EDGE,-0.5*SW,0.5*SW,EDGE],b=[];
    for(let z=Y0+1;z<Y0+LEN;z+=2)for(const x of lines)b.push([x,0,-z,Math.PI/2,2]);inst(bd,b);
    // lights: rows over every sheet
    const lt=[];for(let z=-4;z<BACK+2;z+=6)for(const x of[-SW-1.4,-SW+1.4,-1.6,1.6,SW-1.4,SW+1.4])lt.push([x,5.5,-z,0,2]);lights=inst(li,lt);
    // the end wall across the whole arena, behind the far houses
    inst(wa,[-1.5,-0.5,0.5,1.5].map(k=>[k*7,0,-(BACK+4),Math.PI,7]));
    simple.forEach(m=>m.visible=false);
  }).catch(e=>console.warn('arena pieces did not load',e));
}
// stands the full length of both sides: tiered concrete rows, blue seats and a crowd
const ROWS=7,RD=0.85,RH=0.45,X0=EDGE+0.7,ZA=Y0-3,ZB=BACK+3.5,SEAT=0.56;
function buildStands(){
  const conc=new THREE.MeshStandardMaterial({color:0x6b7583,roughness:.95}),L2=ZB-ZA,zc=-(ZA+L2/2);
  const seats=[];
  for(const s of[-1,1]){
    for(let r=0;r<ROWS;r++){const h=0.6+r*RH,step=new THREE.Mesh(new THREE.BoxGeometry(RD,h,L2),conc);step.position.set(s*(X0+r*RD+RD/2),h/2,zc);scene.add(step);
      for(let z=ZA+0.4;z<ZB-0.3;z+=SEAT)seats.push([s,r,z]);}
    const glass=new THREE.Mesh(new THREE.BoxGeometry(0.04,0.9,L2),new THREE.MeshStandardMaterial({color:0xcfe3f2,transparent:true,opacity:.28,roughness:.1}));glass.position.set(s*(X0-0.05),1.05,zc);scene.add(glass);
    const rail=new THREE.Mesh(new THREE.BoxGeometry(0.06,0.06,L2),new THREE.MeshStandardMaterial({color:0xdde6ee,metalness:.6,roughness:.3}));rail.position.set(s*(X0-0.05),1.52,zc);scene.add(rail);
    const wall=new THREE.Mesh(new THREE.BoxGeometry(0.4,9,L2+10),new THREE.MeshStandardMaterial({color:0x14305a,roughness:.85}));wall.position.set(s*(X0+ROWS*RD+0.4),4.5,zc);scene.add(wall);
  }
  // seats: a seat and a seat back, instanced
  const seatG=new THREE.BoxGeometry(0.46,0.07,0.42),backG=new THREE.BoxGeometry(0.46,0.42,0.06),blue=new THREE.MeshStandardMaterial({color:0x1F5FB8,roughness:.6});
  const sm=new THREE.InstancedMesh(seatG,blue,seats.length),bm=new THREE.InstancedMesh(backG,blue,seats.length),o=new THREE.Object3D();
  // the crowd: a body and a head for about half the seats
  let rnd=7;const rand=()=>(rnd=(rnd*16807)%2147483647)/2147483647;
  const ppl=seats.filter(()=>rand()<0.5);
  const bodyG=new THREE.CapsuleGeometry(0.17,0.34,3,8),headG=new THREE.SphereGeometry(0.11,10,8);
  const pm=new THREE.InstancedMesh(bodyG,new THREE.MeshStandardMaterial({roughness:.8}),ppl.length),hm=new THREE.InstancedMesh(headG,new THREE.MeshStandardMaterial({roughness:.7}),ppl.length);
  const jackets=[0xC8102E,0xC8102E,0xF2C230,0x0B2545,0xFFFFFF,0x2E7D32,0x6d4c41,0x1F6FB2,0x9e9e9e],skins=[0xf1c9a5,0xe0ac69,0xc68642,0x8d5524,0xffdbac],c=new THREE.Color();
  seats.forEach(([s,r,z],i)=>{const top=0.6+r*RH,x=s*(X0+r*RD+RD*0.55);
    o.rotation.set(0,0,0);o.position.set(x,top+0.24,-z);o.updateMatrix();sm.setMatrixAt(i,o.matrix);
    o.position.set(x+s*0.22,top+0.45,-z);o.rotation.set(0,Math.PI/2,0);o.updateMatrix();bm.setMatrixAt(i,o.matrix);});
  ppl.forEach(([s,r,z],i)=>{const top=0.6+r*RH,x=s*(X0+r*RD+RD*0.5)+ (rand()-.5)*0.05;
    o.rotation.set(0,0,s*0.12);o.position.set(x,top+0.62,-z);o.updateMatrix();pm.setMatrixAt(i,o.matrix);
    o.position.set(x-s*0.04,top+0.98,-z);o.updateMatrix();hm.setMatrixAt(i,o.matrix);
    pm.setColorAt(i,c.setHex(jackets[Math.floor(rand()*jackets.length)]));hm.setColorAt(i,c.setHex(skins[Math.floor(rand()*skins.length)]));});
  for(const m of[sm,bm,pm,hm]){m.frustumCulled=false;scene.add(m);}
}

// the flags of World Curling's member nations, hung in rows from the roof over the ice like a championship arena, facing the hack.
// One picture holds all 79 (10 across, 8 down) and all the flags are one mesh, so they cost one draw on a phone.
// They are part of the roof, so they hide with it in the overhead view.
const FLAGS=79;
function buildFlags(group){
  const tex=flagAtlas();
  const W=1.25,H=0.94,NU=8,PER=20,GAP=1.42,pos=[],uv=[],idx=[],rods=[];
  const rowsZ=[-27,-19.5,-12,-4.5]; // world z of each row: the far end first
  // Canada in the middle of the far row, then everyone in alphabetical order filling the rows from the far end
  const slots=[];for(const z of rowsZ)for(let k=0;k<PER;k++)slots.push([(k-(PER-1)/2)*GAP,z]);
  const mid=Math.floor(PER/2),order=[mid];for(let k=0;k<PER*rowsZ.length;k++)if(k!==mid)order.push(k);
  for(let i=0;i<FLAGS;i++){const [xc,zc]=slots[order[i]],col=i%10,row=Math.floor(i/10),base=pos.length/3,ph=i*1.7,yc=7.55-(Math.abs(xc)>11?0.0:0);
    for(let vv=0;vv<=1;vv++)for(let k=0;k<=NU;k++){const u=k/NU,v=vv,wave=Math.sin(u*Math.PI*2.2+ph)*0.05*u;
      pos.push(xc+(u-0.5)*W,yc+(v-0.5)*H-u*0.05*(1-v),zc+wave);uv.push((col+u)/10,1-(row+1-v)/8);}
    for(let k=0;k<NU;k++){const a=base+k,b=base+k+1,c=base+NU+1+k,d=c+1;idx.push(a,b,d,a,d,c);}
    rods.push([xc,yc+H/2+0.03,zc]);}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(idx);g.computeVertexNormals();
  const m=new THREE.Mesh(g,new THREE.MeshStandardMaterial({map:tex,side:THREE.DoubleSide,roughness:.85}));m.frustumCulled=false;group.add(m);
  // a pole above each flag, and wires up to the truss
  const rm=new THREE.InstancedMesh(new THREE.BoxGeometry(W+0.1,0.045,0.045),new THREE.MeshStandardMaterial({color:0xcfd8e2,metalness:.6,roughness:.35}),rods.length),o=new THREE.Object3D();
  rods.forEach((r,i)=>{o.position.set(r[0],r[1],r[2]);o.updateMatrix();rm.setMatrixAt(i,o.matrix);});rm.frustumCulled=false;group.add(rm);
  const wm=new THREE.InstancedMesh(new THREE.BoxGeometry(0.015,1,0.015),new THREE.MeshStandardMaterial({color:0x8fa1b3}),rods.length*2);let n=0;
  rods.forEach(r=>{for(const dx of[-W/2+0.08,W/2-0.08]){const h=8.9-r[1];o.position.set(r[0]+dx,r[1]+h/2,r[2]);o.scale.set(1,h,1);o.updateMatrix();wm.setMatrixAt(n++,o.matrix);}});o.scale.set(1,1,1);wm.frustumCulled=false;group.add(wm);
}
// the roof: a dark ceiling with steel trusses across the arena
function buildRoof(){
  const W=2*(X0+ROWS*RD+0.6),zc=-(Y0+LEN/2);
  const ceil=new THREE.Mesh(new THREE.PlaneGeometry(W,LEN+16),new THREE.MeshStandardMaterial({color:0x0f2238,side:THREE.DoubleSide,roughness:1}));ceil.rotation.x=Math.PI/2;ceil.position.set(0,9.5,zc);roof=new THREE.Group();roof.add(ceil);
  const n=Math.ceil((LEN+12)/5),tm=new THREE.InstancedMesh(new THREE.BoxGeometry(W,0.5,0.18),new THREE.MeshStandardMaterial({color:0x8fa1b3,metalness:.5,roughness:.5}),n*2),o=new THREE.Object3D();
  for(let i=0;i<n;i++){const z=-(Y0-6+i*5);o.position.set(0,8.9,z);o.updateMatrix();tm.setMatrixAt(i*2,o.matrix);o.position.set(0,8.2,z);o.scale.set(1,0.25,1);o.updateMatrix();tm.setMatrixAt(i*2+1,o.matrix);o.scale.set(1,1,1);}
  tm.frustumCulled=false;roof.add(tm);buildFlags(roof);scene.add(roof);
}
let roof=null;
const loader=new GLTFLoader();
const cache={};
const getScene=url=>cache[url]||(cache[url]=new Promise((res,rej)=>loader.load(url,g=>res(g.scene),undefined,rej)));
let teams={};
// a team on the ice: the thrower, two sweepers and the skip, each with a broom in the team colour
async function load(team,urls,onProgress){
  if(teams[team])teams[team].forEach(m=>{scene.remove(m.R.group);scene.remove(m.b.g);scene.remove(m.b.head);});
  const list=[];let n=0;
  for(const u of urls){
    const sc=await getScene(u);n++;onProgress&&onProgress(n/urls.length);
    const R=rig(sc.clone(true));R.group.visible=false;scene.add(R.group);
    R.group.children.forEach(c=>c.userData.team&&c.userData.team.value.setHex(COL[team]));
    const b=makeBroom();b.head.material=b.head.material.clone();b.head.material.color.setHex(COL[team]);b.pole.material=b.pole.material.clone();
    scene.add(b.g);scene.add(b.head);b.g.visible=b.head.visible=false;
    list.push({R,b});
  }
  teams[team]=list;
  applyLook(team);
}
// store gear on the curler: jackets get stripes and a yoke, brooms get their own pole and head colours
const LOOKS={},JACKETS={jacket_1:{stripe:0,yoke:0},jacket_2:{stripe:1,trim:0xffffff,yoke:0},jacket_3:{stripe:1,trim:0xffffff,yoke:1,yokeC:0xF4F7FA},
  jacket_4:{stripe:2,trim:0xC9861E,yoke:1,yokeC:0x15181d,sheen:1}};
const BROOMS={broom_1:{pole:0x0B2545,head:null},broom_2:{pole:0xF4F7FA,head:null},broom_3:{pole:0x111111,head:null,rough:.3},
  broom_4:{pole:0x2a2f36,head:0x111111,metal:.6,rough:.25},broom_5:{pole:0xD4AF37,head:0xD4AF37,metal:.85,rough:.2}};
function applyLook(team){
  const L=LOOKS[team]||{},j0=JACKETS[L.jacket]||JACKETS.jacket_1,bm=BROOMS[L.broom]||BROOMS.broom_1,C=L.country||null;
  // a country: its main colour for the jersey; the starter jacket gets shoulders in its second colour
  const j=C&&(!L.jacket||L.jacket==='jacket_1')?{...j0,yoke:1,yokeC:C.secondary}:j0;
  if(C&&(!C.tex||C.texFor!==C.i)){C.tex=backTexture(C);C.texFor=C.i;}
  (teams[team]||[]).forEach(m=>{
    m.R.group.traverse(o=>{if(o.userData&&o.userData.team)o.userData.team.value.setHex(C?C.primary:COL[team]);const k=o.userData&&o.userData.look;if(!k)return;k.stripe.value=j.stripe||0;k.yoke.value=j.yoke||0;k.sheen.value=j.sheen||0;
      k.back.value=C?C.tex:BLANK;k.backOn.value=C?1:0;
      if(j.trim!=null)k.trim.value.setHex(j.trim);if(j.yokeC!=null)k.yokeC.value.setHex(j.yokeC);});
    const pm=m.b.pole.material,hm=m.b.head.material;
    pm.color.setHex(bm.pole);pm.metalness=bm.metal||0;pm.roughness=bm.rough!=null?bm.rough:1;
    hm.color.setHex(bm.head!=null?bm.head:COL[team]);hm.metalness=bm.metal||0;hm.roughness=bm.rough!=null?bm.rough:1;
  });
}
function setLook(team,look){LOOKS[team]={...(LOOKS[team]||{}),...(look||{})};applyLook(team);}
const v3=new THREE.Vector3(),v4=new THREE.Vector3(),v5=new THREE.Vector3(),UP=new THREE.Vector3(0,1,0);
function pole(b,from,hx,hz){
  b.head.position.set(hx,0.025,hz);
  const dx=hx-from.x,dy=0.025-from.y,dz=hz-from.z,L=Math.hypot(dx,dy,dz);
  b.pole.scale.y=L;b.pole.position.set((from.x+hx)/2,(from.y+0.025)/2,(from.z+hz)/2);
  b.pole.quaternion.setFromUnitVectors(UP,v4.set(dx,dy,dz).normalize());
  b.g.visible=b.head.visible=true;
}
function walk(m,now,i){const c=Math.sin(now*7+i*1.3),b=m.R.bones;b.rTh.rotation.x+=c*0.35;b.lTh.rotation.x-=c*0.35;b.rSh2.rotation.x+=Math.max(0,-c)*0.45;b.lSh2.rotation.x+=Math.max(0,c)*0.45;}
function place(m,x,y,rotY){m.R.group.position.set(x,0,-y);m.R.group.rotation.y=rotY;m.R.group.visible=true;m.R.group.updateMatrixWorld(true);}
function hands(m){m.R.bones.rHand.getWorldPosition(v3);m.R.bones.lHand.getWorldPosition(v5);return v3.add(v5).multiplyScalar(0.5);}
const camPos=new THREE.Vector3(),camLook=new THREE.Vector3(),tp=new THREE.Vector3(),tl=new THREE.Vector3();
let camInit=false;
function frame(st){
  if(!ok)return;
  const w=renderer.domElement.clientWidth,h=renderer.domElement.clientHeight;
  if(renderer.domElement.width!==Math.round(w*renderer.getPixelRatio())){renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();}
  for(const t in teams)if(+t!==st.team)teams[t].forEach(m=>{m.R.group.visible=false;m.b.g.visible=m.b.head.visible=false;});
  const T=teams[st.team];if(!T)return;
  const [th,s1,s2,sk]=T,cy=st.curlerY,stn=st.stone,now=performance.now()/1000;
  // thrower
  if(st.pose==='set')applyPose(th.R,'set','back',st.back);else applyPose(th.R,'back','slide',Math.min(1,st.slide));
  place(th,0,cy-0.62,Math.PI);
  th.R.bones.lHand.getWorldPosition(v3);pole(th.b,v3,v3.x+0.35,v3.z-0.1);
  blob.position.set(0,0.003,-(cy-0.7));blob.scale.set(0.9,1.6,1);
  // sweepers: waiting by the hog line, then walking with the stone
  const moving=stn&&stn.moving;
  [s1,s2].forEach((m,i)=>{
    if(!m)return;const sd=i?1:-1;
    if(moving&&stn.y<st.sweepTo){
      const o=st.sweeping?Math.sin(now*16+i*1.7):0;
      if(st.sweeping)applyPose(m.R,'sweep','sweep2',(o+1)/2);else applyPose(m.R,'sweep','sweep',0);
      walk(m,now,i);
      place(m,stn.x+sd*0.7,stn.y+0.55,Math.PI-sd*0.75);
      pole(m.b,hands(m),stn.x+sd*(0.12+0.08*o),-(stn.y+0.38));
    }else{
      applyPose(m.R,'ready','ready',0);
      const y=stn?Math.max(-0.8,Math.min(st.sweepTo,stn.y)+0.9):-0.8;
      place(m,(stn&&stn.y>0?stn.x:0)+sd*1.35,y,Math.PI-sd*0.9);
      const hp=hands(m);pole(m.b,hp,hp.x-sd*0.2,hp.z-0.25);
    }
  });
  // the skip holds the broom where the shot should go
  if(sk){applyPose(sk.R,'skip','skip',0);const bx=st.broomX??0;place(sk,bx+0.05,TEEF+0.75,0);sk.R.bones.rHand.getWorldPosition(v3);pole(sk.b,v3,bx,-TEEF);}
  if(marker){marker.visible=st.broomX!=null;if(marker.visible)marker.position.set(st.broomX,0,-TEEF);}
  // every other stone in play
  // rocks off to the side, like a real sheet: each team's unthrown rocks lined up along its side boards between the home house and the hog line,
  // and rocks knocked out of play parked along the side boards at the far end, past the hog line
  {let k=0;const pk=st.park||[];
   pk.forEach((c,t)=>{const sx=t===0?-1:1;
     for(let i=0;i<c.left&&i<8;i++){const p=parked[k++];p.visible=true;p.position.set(sx*2.1,0,-(-4.1+i*0.38));p.rotation.y=sx*0.6+i;setTeam(p,t);}
     for(let i=0;i<c.out&&i<8;i++){const p=parked[k++];p.visible=true;p.position.set(sx*2.12,0,-(HOGF+0.7+i*0.4));p.rotation.y=sx*0.6+i;setTeam(p,t);}});
   for(;k<parked.length;k++)parked[k].visible=false;}
  const others=st.stones||[];pool.forEach((p,i)=>{const o=others[i];p.visible=!!o;if(o){p.position.set(o.x,0,-o.y);p.rotation.y=-(o.rot||0);setTeam(p,o.team);}});
  // stone
  setTeam(stoneG,st.stoneTeam);
  if(stn){stoneG.position.set(stn.x,0,-stn.y);stoneG.rotation.y=-(stn.rot||0);}
  else{th.R.bones.rHand.getWorldPosition(v3);stoneG.position.set(v3.x,0,v3.z-0.12);stoneG.rotation.y=0;}
  // camera: behind the thrower, then chasing the stone, then up over the house
  if(!stn||st.view==='deliver'){const c=Math.max(cy,stn?Math.min(stn.y-3.5,cy+4):cy);tp.set(0,2.5,-c+4.8);tl.set(0,0.1,-c-16);}
  else{
    // overhead: high above the sheet, following the stone down the ice, then holding over the house
    const fy=Math.max(2,Math.min(stn.y,TEEF-1.2));
    tp.set(0,9.5,-(fy-3.0));tl.set(0,0,-(fy+1.4));
  }
  if(lights)lights.visible=st.view!=='over';if(roof)roof.visible=st.view!=='over';
  if(!camInit||st.snap){camPos.copy(tp);camLook.copy(tl);camInit=true;}
  else{camPos.lerp(tp,0.08);camLook.lerp(tl,0.08);}
  camera.position.copy(camPos);camera.lookAt(camLook);
  renderer.render(scene,camera);
}
function reset(){camInit=false;}
// store pictures: renders one curler, jacket close-up or broom on a plain background and returns a PNG data URL
let thumbScene=null,thumbCam=null;
function thumb(o){
  if(!ok)return null;const m=(teams[o.team||0]||[])[0];if(!m)return null;
  if(!thumbScene){thumbScene=new THREE.Scene();thumbScene.background=new THREE.Color(0x13304f);
    thumbScene.add(new THREE.HemisphereLight(0xffffff,0x5a7090,2.2));const d=new THREE.DirectionalLight(0xffffff,2.2);d.position.set(2,4,5);thumbScene.add(d);
    thumbCam=new THREE.PerspectiveCamera(32,1,0.05,50);}
  const S=o.size||256,pr=renderer.getPixelRatio();renderer.setPixelRatio(1);renderer.setSize(S,S,false);thumbCam.aspect=1;thumbCam.updateProjectionMatrix();
  const g=m.R.group,par=g.parent,bp=m.b.g.parent,hp=m.b.head.parent,vis=[g.visible,m.b.g.visible,m.b.head.visible];
  applyPose(m.R,'stand','stand',0);g.position.set(0,0,0);g.rotation.y=o.what==='jacket'?Math.PI+0.5:0.45;g.visible=true;g.updateMatrixWorld(true);
  if(o.what==='broom'){thumbScene.add(m.b.g,m.b.head);pole(m.b,new THREE.Vector3(-0.32,1.15,0),0.3,0.05);thumbCam.position.set(0.1,0.6,2.15);thumbCam.lookAt(0,0.56,0);}
  else{thumbScene.add(g);if(o.what==='jacket'){thumbCam.position.set(0,1.28,1.25);thumbCam.lookAt(0,1.2,0);}else{thumbCam.position.set(0,0.95,3.15);thumbCam.lookAt(0,0.88,0);}}
  renderer.render(thumbScene,thumbCam);const url=renderer.domElement.toDataURL('image/png');
  if(par)par.add(g);if(bp)bp.add(m.b.g);if(hp)hp.add(m.b.head);[g.visible,m.b.g.visible,m.b.head.visible]=vis;
  renderer.setPixelRatio(pr);renderer.setSize(1,1,false);
  return url;
}
window.H3D={init,load,frame,reset,setLook,thumb};
window.dispatchEvent(new Event('h3d'));
