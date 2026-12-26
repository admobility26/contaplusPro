import type { Account, Category, Transaction, TransactionEditRecord } from "../types";
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function createTransactionRecord(before:Transaction[],after:Transaction[],label:string,id=crypto.randomUUID(),time=new Date().toISOString()):TransactionEditRecord|null {
  const b=new Map(before.map(t=>[t.id,t])),a=new Map(after.map(t=>[t.id,t]));
  const changes=[...new Set([...b.keys(),...a.keys()])].filter(key=>!equal(b.get(key),a.get(key))).map(key=>({
    ...(b.has(key)?{before:b.get(key)!}:{}),...(a.has(key)?{after:a.get(key)!}:{})
  }));
  return changes.length?{id,time,label,changes}:null;
}
export function reverseTransactionRecord(rows:Transaction[],record:TransactionEditRecord,accounts:Account[],categories:Category[]) {
  const map=new Map(rows.map(t=>[t.id,t]));
  for(const c of record.changes) {
    const id=(c.after||c.before)!.id;
    if(c.after?!equal(map.get(id),c.after):map.has(id))
      throw new Error("Un movimiento cambió después de esta operación. No se puede deshacer de forma segura.");
    if(c.before && (!accounts.some(a=>a.id===c.before!.accountId)||!categories.some(cat=>cat.id===c.before!.categoryId)))
      throw new Error("Una cuenta o categoría original ya no existe.");
  }
  for(const c of record.changes) {
    const id=(c.after||c.before)!.id;
    if(c.before)map.set(id,c.before);else map.delete(id);
  }
  return [...map.values()];
}
export function bulkCategoryChange(rows:Transaction[], ids:string[], category:Category,time=new Date().toISOString()) {
  const selected=new Set(ids);
  if(!selected.size)throw new Error("Selecciona movimientos.");
  if([...selected].some(id=>!rows.some(r=>r.id===id)))throw new Error("Algún movimiento ya no existe.");
  // Reclassify only transactions with the existing type. Transfers keep their linked accounting.
  for(const r of rows.filter(r=>selected.has(r.id))) {
    if(r.type!==category.type || r.type==="transfer" || r.transferPairId)throw new Error("Selecciona únicamente gastos o ingresos del mismo tipo. Las transferencias se editan por separado.");
  }
  return rows.map(t=>selected.has(t.id)?{...t,categoryId:category.id,reviewed:true,categoryConfirmed:true,updatedAt:time}:t);
}
