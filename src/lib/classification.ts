import type { Category, Transaction, TxType } from "../types";
export const merchantKey = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim()
    .replace(/\b(?:compra|pago|cargo|recibo|tarjeta|visa|tpv|adeudo)\b/g,"")
    .replace(/\b\d+\b/g,"").replace(/\s+/g," ").trim();

/** Exact merchant+type and explicit confirmations only; conflicting old suggestions are not rules. */
export function learnedCategory(description:string, type:TxType|"", categories:Category[], history:Transaction[]) {
  const key=merchantKey(description);
  if (!type || type==="transfer" || key.length<3) return undefined;
  const matches=history.filter(t=>t.reviewed && !t.excluded && t.type===type &&
    (merchantKey(t.merchant||t.description)===key || merchantKey(t.importedDescription||"")===key) && categories.some(c=>c.id===t.categoryId && c.type===type));
  const explicit=matches.filter(t=>t.categoryConfirmed || t.source==="manual");
  const pool=explicit.length ? explicit : matches;
  if (!pool.length) return undefined;
  // A later explicit correction takes precedence; incompatible legacy rows remain uncertain.
  if (explicit.length) {
    const sorted=explicit.slice().sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
    const newest=sorted[0]!;
    if (sorted.some(t=>t.updatedAt===newest.updatedAt && t.categoryId!==newest.categoryId)) return undefined;
    return categories.find(c=>c.id===newest.categoryId);
  }
  if (new Set(pool.map(t=>t.categoryId)).size!==1) return undefined;
  return categories.find(c=>c.id===pool[0]!.categoryId);
}
