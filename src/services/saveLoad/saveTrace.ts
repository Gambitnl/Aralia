/** DEV-only, fixed-label timing marks for ordinary saves. No save state,
 * coordinates, ids, errors or payload bytes cross this boundary. */
const KINDS = ['manual','rolling','checkpoint'] as const;
const STAGES = ['start','capture-ready','capture-refused','capture-skipped','storage-ready',
  'mutation-wait','mutation-entered','payload-prepared','payload-stored','persisted','failed'] as const;
const CAPTURES = ['no-owner','ready-empty','physical-only','first-source','retained-source'] as const;
type SaveTraceKind = typeof KINDS[number];
type SaveTraceStage = typeof STAGES[number];
export type SaveTraceCapture = typeof CAPTURES[number];
const PREFIX='[world3d-save-trace] ';

export function saveTraceEnabled(devBuild:boolean,devMode:boolean,search:string,navigationUrl?:string):boolean {
  if(!devBuild||!devMode)return false;
  try {
    const current=new URLSearchParams(search).get('wf_save_trace');
    return (current ?? (navigationUrl ? new URL(navigationUrl).searchParams.get('wf_save_trace') : null))==='1';
  }catch{return false;}
}

export function createSaveTraceRecorder(now:()=>number,log:(line:string)=>void){
  let attempts=0;
  return {begin(kind:SaveTraceKind){
    if(attempts>=24||!KINDS.includes(kind))return;
    const attempt=++attempts;
    const readTime=()=>{try{const n=now();return Number.isFinite(n)?n:null;}catch{return null;}};
    const started=readTime();
    const seen=new Set<SaveTraceStage>();
    const stage=(stage:SaveTraceStage,captureKind?:SaveTraceCapture)=>{
      if(!STAGES.includes(stage)||seen.has(stage))return;
      seen.add(stage);
      const n=readTime(), atMs=n===null?null:Math.round(n);
      try {
        log(PREFIX+JSON.stringify({attempt,kind,stage,atMs,
          elapsedMs:n===null||started===null?null:Math.round(n-started),
          ...(stage==='capture-ready'&&captureKind&&CAPTURES.includes(captureKind)?{captureKind}:{})}));
      }catch{/* Observing a save never participates in saving. */}
    };
    stage('start');
    return {stage,captureReady:(kind:SaveTraceCapture)=>stage('capture-ready',kind)};
  }};
}
export type SaveTraceAttempt = NonNullable<ReturnType<ReturnType<typeof createSaveTraceRecorder>['begin']>>;
let browserRecorder:ReturnType<typeof createSaveTraceRecorder>|undefined;
export function beginBrowserSaveTrace(devMode:boolean,kind:SaveTraceKind):SaveTraceAttempt|undefined {
  if(!import.meta.env.DEV||!devMode||typeof window==='undefined')return;
  try{
    const search=window.location.search;
    const original=(performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming|undefined)?.name;
    if(!saveTraceEnabled(true,devMode,search,original))return;
    browserRecorder??=createSaveTraceRecorder(()=>performance.now(),line=>console.info(line));
    return browserRecorder.begin(kind);
  }catch{return undefined;}
}
