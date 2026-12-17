/** Same-document priority only. Never cancels an active save or touches the
 * browser locks, retained source, storage path or another tab. */
let pending=0;

export function isExplicitManualSavePending():boolean { return pending>0; }

export async function withExplicitManualSave<T>(save:()=>Promise<T>):Promise<T> {
  pending++;
  try { return await save(); }
  finally { pending--; }
}
