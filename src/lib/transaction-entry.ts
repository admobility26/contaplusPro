import type { Account, Category, Transaction } from "../types";
import { money, validDate } from "./household";

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

export function editSource(row: Transaction, rows: Transaction[]): Transaction {
  // Always present the debit side of a linked transfer as the origin.
  if (row.type === "transfer" && row.amount > 0 && row.transferPairId) {
    const pair = rows.find(t => t.id === row.transferPairId && t.transferPairId === row.id && t.amount < 0);
    if (pair) return pair;
  }
  return row;
}

/** Pure, atomic write plan used for the manual editor and assistant. */
export function applyTransactionEntry(
  rows: Transaction[], txn: Transaction, accounts: Account[], categories: Category[],
  makeId = () => crypto.randomUUID(), time = new Date().toISOString(),
): Transaction[] {
  const existing = rows.find(row=>row.id === txn.id);
  const oldPair = existing?.transferPairId ? rows.find(r=>r.id===existing.transferPairId) : undefined;
  if (oldPair && oldPair.transferPairId !== existing?.id)
    throw new Error("La transferencia está vinculada de forma inconsistente; revisa ambos movimientos.");
  if (!txn.description.trim() || !validDate(txn.date))
    throw new Error("Introduce un concepto y una fecha válidos.");
  if (!["expense","income","transfer"].includes(txn.type) || !Number.isFinite(txn.amount) || !Number.isSafeInteger(Math.round(txn.amount*100)) || money(Math.abs(txn.amount)) === 0)
    throw new Error("Introduce un importe mayor de cero y un tipo válido.");
  if (!accounts.some(a=>a.id===txn.accountId))
    throw new Error("Selecciona una cuenta válida.");
  if (!categories.some(c=>c.id===txn.categoryId && c.type===txn.type))
    throw new Error("Selecciona una categoría del tipo correcto.");
  const linked = txn.type === "transfer" && Boolean(txn.transferAccountId);
  // A historical inbound side without a linked partner can remain an individual bank entry.
  if (txn.type === "transfer" && !linked && txn.categoryId !== "exp-card" && (!existing || existing.transferPairId || existing.type !== "transfer"))
    throw new Error("Selecciona la cuenta de destino.");
  if (linked && (txn.transferAccountId===txn.accountId || !accounts.some(a=>a.id===txn.transferAccountId)))
    throw new Error("Selecciona dos cuentas distintas y válidas.");
  const incoming = linked && existing?.type === "transfer" && existing.amount > 0;
  const amount = money(txn.type === "income" || incoming || (!linked && txn.type==="transfer" && txn.amount>0) ? Math.abs(txn.amount) : -Math.abs(txn.amount));
  const clean: Transaction = {...txn,amount,description:txn.description.trim(),updatedAt:time,reviewed:txn.reviewed};
  if (existing) {
    clean.createdAt=existing.createdAt;
    clean.source=existing.source;
    if (existing.sourceFile) clean.sourceFile=existing.sourceFile; else delete clean.sourceFile;
    if (existing.importedDescription)clean.importedDescription=existing.importedDescription;
    else if (existing.source==="pdf"||existing.source==="csv")clean.importedDescription=existing.description;
    if (clean.description!==existing.description) delete clean.merchant;
  }
  if (clean.type !== "transfer") {
    delete clean.transferAccountId;
    delete clean.transferPairId;
  }
  // Stale credit metadata must not turn a normal movement into a card payment.
  const account=accounts.find(a=>a.id===clean.accountId)!;
  if (account.type !== "credit" || clean.type !== "expense") {
    delete clean.installmentEnabled; delete clean.installmentNumber; delete clean.installmentCount;
    delete clean.installmentPrincipal; delete clean.installmentInterest;
  } else if (clean.installmentEnabled) {
    const n=clean.installmentNumber, total=clean.installmentCount;
    if (!Number.isInteger(n) || !Number.isInteger(total) || n!<1 || total!<n! || total!>120 ||
        !Number.isFinite(clean.installmentPrincipal) || !Number.isFinite(clean.installmentInterest) ||
        clean.installmentPrincipal!<0 || clean.installmentInterest!<0 ||
        money(clean.installmentPrincipal!+clean.installmentInterest!)!==Math.abs(clean.amount))
      throw new Error("Comprueba los datos de las cuotas: número, principal e interés.");
  } else {
    delete clean.installmentNumber; delete clean.installmentCount;
    delete clean.installmentPrincipal; delete clean.installmentInterest;
  }
  if (account.type !== "paypal" || clean.type === "transfer") delete clean.fundingAccountId;
  if (clean.categoryId!=="exp-card" || clean.type!=="transfer" || linked) delete clean.cardAccountId;
  if (clean.cardAccountId && !accounts.some(a=>a.id===clean.cardAccountId && a.type==="credit"))
    throw new Error("Selecciona una tarjeta válida.");
  if (account.type!=="credit" && clean.categoryId!=="exp-card") delete clean.statementMonth;
  if (linked) {
    delete clean.statementMonth; delete clean.cardAccountId;
    delete clean.fundingAccountId;
  }
  const remaining=rows.filter(row=>row.id!==clean.id && row.id!==oldPair?.id);
  const sameEntry=(a:Transaction,b:Transaction)=>a.accountId===b.accountId && a.date===b.date &&
    Math.abs(a.amount-b.amount)<0.005 && norm(a.description)===norm(b.description);
  const check=(next:Transaction,previous?:Transaction)=>{
    // Existing bank duplicates may be legitimate. Permit recategorizing them
    // without forcing deletion; block new duplicates produced by edits.
    if (!(previous && sameEntry(next,previous)) && remaining.some(row=>sameEntry(row,next)))
      throw new Error("Ya existe un movimiento igual en esta cuenta y fecha.");
  };
  check(clean,existing);
  if (!linked) {
    delete clean.transferPairId;
    return [...remaining,clean];
  }
  clean.transferPairId=oldPair?.id || makeId();
  if (clean.transferPairId===clean.id || remaining.some(t=>t.id===clean.transferPairId))
    throw new Error("Identificador de transferencia duplicado.");
  const pair:Transaction={
    ...clean, id:clean.transferPairId, accountId:clean.transferAccountId!,
    transferAccountId:clean.accountId, transferPairId:clean.id, amount:-clean.amount,
    source:oldPair?.source || "manual",
    createdAt:oldPair?.createdAt || existing?.createdAt || time,
  };
  if (oldPair?.sourceFile) pair.sourceFile=oldPair.sourceFile; else delete pair.sourceFile;
  if(oldPair?.importedDescription)pair.importedDescription=oldPair.importedDescription;else if(oldPair?.source==="pdf"||oldPair?.source==="csv")pair.importedDescription=oldPair.description;else delete pair.importedDescription;
  check(pair,oldPair);
  return [...remaining,clean,pair];
}
