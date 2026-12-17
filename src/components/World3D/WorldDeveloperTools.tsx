// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 17:21:30
 * Dependents: components/World3D/World3DScene.tsx, components/World3D/World3DWrapper.tsx
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useSyncExternalStore } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { RiverWorldRiver } from './water/riverWorldSite';
import type { WaterBrush } from '@/systems/world3d/river/riverWaterBrush';
import { insideRiverFootprintCut } from './gpu/riverFootprintCut';
import { ROAD_SURFACE } from '@/systems/world3d/roadGeometry';

type Mode = 'Inspect' | 'Add water' | 'Grab level';
type Shape = Extract<WaterBrush,{kind:'add'}>['shape'];
interface Readout { title: string; coords: string; layers: string; live: boolean }
const empty = { title:'Point at the world', coords:'', layers:'', live:false };
const initial = {
  mode: 'Inspect' as Mode, shape: 'circle' as Shape, radius: 5, volume: 25,
  hit: empty, coverage:'', message:'', busy:false, drag:null as number | null,
  // Developer lighting override: pins sky/sun time-of-day to solar noon (13:00) for inspection.
  noonLight: false,
};

// One instance per mounted playthrough. Only the small panel subscribes to
// pointer data. Inspecting a road should never re-render the world wrapper.
export class WorldToolState {
  private value = initial;
  private listeners = new Set<() => void>();
  get = () => this.value;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  set = (patch: Partial<typeof initial>) => {
    this.value = {...this.value,...patch};
    this.listeners.forEach(fn=>fn());
  };
}

const modes: Mode[] = ['Inspect','Add water','Grab level'];
const shapes: Shape[] = ['circle','square','strip'];
export function WorldToolPanel({tools,open,toggle}: {tools:WorldToolState;open:boolean;toggle:()=>void}) {
  const s = useSyncExternalStore(tools.subscribe,tools.get);
  useEffect(()=>{
    if (!open || s.mode==='Inspect') return;
    const update = () => {
      const flood = activeRiver()?.flood;
      const g = flood?.grid;
      const state = flood?.error ? ' · Expansion failed' : flood?.transferring ? ' · Moving water…'
        : flood?.nearEdge && g?.dx === 2 ? ' · Flood at outer limit' : '';
      const coverage = g ? `Live · ${g.nx*g.dx} × ${g.nz*g.dx} m · ${g.dx} m cells${state}` : 'Waiting for live water…';
      if (coverage!==tools.get().coverage) tools.set({coverage});
    };
    update();
    const id = setInterval(update, 350);
    return ()=>clearInterval(id);
  },[open,s.mode,tools]);
  const button = (active:boolean) => 'rounded px-2 py-1.5 font-medium transition-colors ' +
    (active ? 'bg-cyan-200 text-slate-950' : 'bg-slate-700 text-slate-100 hover:bg-slate-600');
  const select = (mode:Mode) => tools.set({mode,drag:null,message:''});
  return <section aria-label="World developer tools" className="max-h-[min(55vh,32rem)] max-w-full overflow-y-auto rounded-lg border border-slate-600 bg-slate-950/95 text-xs text-slate-100 shadow-xl"
    style={{width:open?310:undefined}} onKeyDown={e=>{if(e.key==='Escape')select('Inspect');}}>
    <button className="flex w-full items-center justify-between gap-4 px-3 py-2 hover:bg-slate-800" aria-expanded={open}
      onClick={()=>{select('Inspect');toggle();}}>
      <span className="font-semibold text-cyan-100">World inspector</span>
      <span className="text-[10px] uppercase tracking-widest text-slate-400">Dev {open?'▴':'▾'}</span>
    </button>
    {open && <div className="space-y-3 border-t border-slate-700 p-3">
      <div className="flex justify-between gap-1">{modes.map(mode=>
        <button key={mode} aria-pressed={s.mode===mode} className={button(s.mode===mode)} onClick={()=>select(mode)}>{mode}</button>)}</div>
      <div className="flex items-center justify-between gap-2 rounded bg-slate-900/70 px-2 py-1.5">
        <span className="text-slate-300">Sun Lighting</span>
        <button
          type="button"
          aria-pressed={s.noonLight}
          className={button(s.noonLight)}
          onClick={()=>tools.set({noonLight:!s.noonLight})}
        >
          {s.noonLight ? 'Noon light (13:00)' : 'Live clock'}
        </button>
      </div>
      <div className="space-y-1 rounded bg-slate-900 p-2 leading-5">
        <strong className="text-sm text-cyan-100">{s.hit.title}</strong>
        <div className="font-mono text-[11px] text-slate-200">{s.hit.coords}</div>
        {s.hit.layers && <div className="text-slate-400">Below · {s.hit.layers}</div>}
      </div>
      {s.mode==='Add water' && <>
        <div className="flex gap-2">{shapes.map(shape=><button key={shape} className={button(shape===s.shape)+' flex-1 capitalize'}
          aria-pressed={shape===s.shape} onClick={()=>tools.set({shape,message:''})}>{shape}</button>)}</div>
        <label className="block">Width · {2*s.radius} m {s.shape==='strip'?' × '+(s.radius/2)+' m':''}
          <input type="range" className="block w-full accent-cyan-300" min={1} max={20} step={1} value={s.radius} onChange={e=>tools.set({radius:+e.target.value})}/></label>
        <label className="flex items-center justify-between">Volume per click · m³
          <input className="w-24 rounded border border-slate-600 bg-slate-800 px-2 py-1" type="number" min={0.1} max={2000} step="any" value={s.volume||''}
            onChange={e=>tools.set({volume:Number(e.target.value)})}/></label>
        <p>Click ground or water inside the live grid. Water spreads with the current and slope.</p>
      </>}
      {s.mode==='Grab level' && <p>Drag on live water. Up raises the connected body, down lowers it. Release to apply. Esc cancels.</p>}
      {s.mode!=='Inspect' && <p className="text-slate-400"><span className="block text-cyan-100">{s.coverage}</span>Temporary edits. Return to Inspect to pan.</p>}
      <div role="status" className="font-medium text-cyan-200">{s.busy?'Applying…':s.drag!==null?(s.drag>0?'+':'')+s.drag.toFixed(2)+' m':s.message}</div>
    </div>}
  </section>;
}

const surfaceNames: Record<number,string> = {
  [ROAD_SURFACE.setts]:'Cut stone paving', [ROAD_SURFACE.cobble]:'Cobblestone street',
  [ROAD_SURFACE.flagstone]:'Flagstone square', [ROAD_SURFACE.lane]:'Dirt lane',
  [ROAD_SURFACE.curb]:'Stone curb', [ROAD_SURFACE.highway]:'Highway', [ROAD_SURFACE.road]:'Dirt road',
  [ROAD_SURFACE.path]:'Path', [ROAD_SURFACE.trail]:'Trail', [ROAD_SURFACE.vergeDirt]:'Dirt verge',
  [ROAD_SURFACE.vergePaved]:'Paved verge',
};
function label(hit:THREE.Intersection) {
  const mesh = hit.object as THREE.Mesh;
  const kind = mesh.geometry?.getAttribute('road')?.getW(hit.face?.a ?? 0);
  if (kind && surfaceNames[kind]) return surfaceNames[kind];
  let obj: THREE.Object3D | null = mesh;
  while (obj && !obj.name) obj = obj.parent;
  if (obj?.name==='world3d:far-shell') return 'Distant terrain';
  const name = obj?.name.replace(/^world3d:/,'').replaceAll('-',' ') || mesh.type;
  return name==='decks'?'Bridge / deck':name==='water'?'Distant water':name[0].toUpperCase()+name.slice(1);
}

function activeRiver() {
  const site=(window as unknown as {__wf3dRiverSite?:RiverWorldRiver}).__wf3dRiverSite;
  return site?.mode==='world' && site.world ? site : undefined;
}

export function WorldToolPicker({tools,origin}:{tools:WorldToolState;origin:{x:number;z:number}}) {
  const {gl, camera, scene} = useThree();
  useEffect(()=>{
    const canvas=gl.domElement, pointer=new THREE.Vector2(), ray=new THREE.Raycaster();
    // The river is composited in a separate, rotated scene. Share its current
    // triangles for picking without parenting or changing the rendered mesh.
    const water=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
    water.geometry.dispose();
    const ring = new THREE.Line(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0x67e8f9,depthTest:false,transparent:true}));
    ring.name='Water brush'; ring.renderOrder=999; ring.visible=false;
    scene.add(ring);
    let last:PointerEvent|undefined,dirty=false;
    let gesture: {id:number;y:number;site:RiverWorldRiver;x:number;z:number;mode:Mode}|null=null;
    const bounds=new THREE.Sphere();
    const pick=(event:PointerEvent)=>{
      const rect=canvas.getBoundingClientRect();
      pointer.set(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height);
      ray.setFromCamera(pointer,camera);
      const hits:THREE.Intersection[]=[];
      const site=activeRiver();
      if(site && site.layer.water){
        water.geometry=site.layer.water.geometry;
        water.position.copy(site.placement);
        water.rotation.y=-site.yaw;
        water.updateMatrixWorld();
        ray.intersectObject(water,false,hits);
      }
      scene.traverseVisible(obj=>{
        if (!(obj as THREE.Mesh).isMesh || !obj.layers.test(camera.layers)) return;
        const mesh=obj as THREE.Mesh;
        if (mesh.name==='world3d:terrain-skirt'||/sky/i.test(mesh.name)) return;
        // Instanced vegetation can span the whole map. Skip its distant
        // batches before Three iterates over every instance.
        if (mesh instanceof THREE.InstancedMesh && mesh.boundingSphere &&
          !ray.ray.intersectsSphere(bounds.copy(mesh.boundingSphere).applyMatrix4(mesh.matrixWorld))) return;
        if(!Array.isArray(mesh.material) && (!mesh.material.visible || !mesh.material.colorWrite || mesh.material.opacity===0))return;
        // Scenery disables gameplay picks but still occludes the view.
        if (mesh.name==='world3d:far-shell') THREE.Mesh.prototype.raycast.call(mesh,ray,hits);
        else mesh.raycast(ray,hits);
      });
      const visible=hits.filter(h=>{
        if(h.object.name==='world3d:water' && insideRiverFootprintCut(h.point.x,h.point.z))return false;
        const kind=(h.object as THREE.Mesh).geometry.getAttribute('road')?.getW(h.face?.a??0);
        return kind!==ROAD_SURFACE.rutStripe;
      }).sort((a,b)=>a.distance-b.distance);
      const hit=visible[0], s=tools.get();
      ring.visible=false;
      if(!hit){tools.set({hit:{...empty,title:'Sky'}});return;}
      const live=hit.object===water, point=hit.point;
      const coords='X '+(point.x+origin.x).toFixed(2)+'  Y '+point.y.toFixed(2)+'  Z '+(point.z+origin.z).toFixed(2);
      const title=live?'Live water':label(hit);
      const layers=Array.from(new Set(visible.slice(1).map(h=>h.object===water?'Live water':label(h)))).filter(n=>n!==title).slice(0,3).join(' · ');
      tools.set({hit:{title,coords,layers,live}});
      if(!site)return;
      const local=water.worldToLocal(point.clone());
      const valid=live || ['world3d:terrain','world3d:roads','world3d:road-verges'].includes(hit.object.name);
      if(s.mode==='Add water' && valid){
        const r=s.radius, points:THREE.Vector3[]=[];
        for(let i=0;i<64;i++){
          const a=i*Math.PI/32, x=Math.cos(a),z=Math.sin(a);
          const k=s.shape==='circle'?r:r/Math.max(Math.abs(x),Math.abs(z));
          points.push(new THREE.Vector3(k*x,0,k*z*(s.shape==='strip'?.25:1)));
        }
        points.push(points[0]);
        ring.geometry.setFromPoints(points);ring.geometry.computeBoundingSphere();
        ring.position.copy(point);ring.rotation.y=-site.yaw;ring.visible=true;
      }
      return {site,x:local.x,z:local.z,live,valid};
    };
    const update=(e:PointerEvent)=>{
      if(!gesture) {last=e;dirty=true;return;}
      if(e.pointerId===gesture.id && gesture.mode==='Grab level')
        tools.set({drag:Math.max(-3,Math.min(3,(gesture.y-e.clientY)/100))});
    };
    const leave=()=>{last=undefined;ring.visible=false;};
    const cancel=()=>{
      if(gesture && canvas.hasPointerCapture(gesture.id))canvas.releasePointerCapture(gesture.id);
      gesture=null;
      tools.set({drag:null});
    };
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape' && tools.get().mode!=='Inspect'){
        e.stopPropagation();cancel();tools.set({mode:'Inspect',message:''});
      }
    };
    const down=(e:PointerEvent)=>{
      const {mode,busy}=tools.get();
      if(mode==='Inspect'||e.button!==0)return;
      e.stopImmediatePropagation();e.preventDefault();
      if(busy||gesture)return;
      const hit=pick(e);
      if(!hit?.valid || (mode==='Grab level' && !hit.live)){
        tools.set({message:mode==='Grab level'?'Point at live water.':'Choose open ground or water near a live river.'});return;
      }
      gesture={...hit,id:e.pointerId,y:e.clientY,mode};
      canvas.setPointerCapture(e.pointerId);
      tools.set({drag:mode==='Grab level'?0:null,message:''});
    };
    const up=(e:PointerEvent)=>{
      if(e.button!==0 || tools.get().mode==='Inspect')return;
      e.stopImmediatePropagation();
      if(!gesture || gesture.id!==e.pointerId)return;
      update(e);
      const {mode,shape,volume,radius,drag}=tools.get();
      const {site,x,z}=gesture;
      cancel();
      if(site!==activeRiver()){tools.set({message:'River changed. Pick again.'});return;}
      if(mode==='Grab level' && !drag)return;
      const edit:WaterBrush=mode==='Grab level'?{kind:'level',x,z,delta:drag!}:{kind:'add',shape,x,z,volume,radius};
      tools.set({busy:true});
      void site.editWater(edit).then(result=>{
        tools.set({message:(result.volume>0?'+':'')+result.volume.toFixed(2)+' m³ · '+result.cells+' cells · '+result.depth.toFixed(2)+' m deep'});
      }).catch(error=>tools.set({message:String(error.message)})).finally(()=>tools.set({busy:false}));
    };
    const click=(e:MouseEvent)=>{if(tools.get().mode!=='Inspect' && e.button===0)e.stopImmediatePropagation();};
    const events=new AbortController(), options={capture:true,signal:events.signal};
    canvas.addEventListener('pointermove',update,options);
    canvas.addEventListener('pointerleave',leave,options);
    canvas.addEventListener('pointerdown',down,options);
    canvas.addEventListener('pointerup',up,options);
    canvas.addEventListener('click',click,options);
    canvas.addEventListener('pointercancel',cancel,options);
    window.addEventListener('keydown',key,options);
    window.addEventListener('blur',cancel,options);
    let params='',pose=new THREE.Matrix4();
    const timer=window.setInterval(()=>{
      const s=tools.get(), next=s.mode+s.radius+s.shape;
      if(s.mode!=='Add water')ring.visible=false;
      if(!last||gesture||(!dirty && params===next && pose.equals(camera.matrixWorld)))return;
      pose.copy(camera.matrixWorld);params=next;dirty=false;pick(last);
    },125);
    return ()=>{
      events.abort();window.clearInterval(timer);cancel();
      scene.remove(ring);ring.geometry.dispose();ring.material.dispose();water.material.dispose();
      tools.set({mode:'Inspect',hit:empty});
    };
  },[gl,camera,scene,tools,origin.x,origin.z]);
  return null;
}
