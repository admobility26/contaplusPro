import type { Account, AppSettings, BackupData, Category, Transaction } from "../types";
import { defaultAccounts, defaultCategories, defaultSettings } from "./defaults";
import { readVaultData, updateVaultData } from "./secure-vault";
import { balanceAt, dayBefore, cents } from "./household";
import { applyTransactionEntry } from "./transaction-entry";
import { isLikelyDuplicate } from "./finance";
import { createTransactionRecord, reverseTransactionRecord, bulkCategoryChange } from "./transaction-history";
import { applyAgentActions, agentSnapshot, type AgentAction, type AgentConfig, type AgentTurn } from "./finance-agent";

/** This application never opens, modifies or deletes the old app's IndexedDB. */
export function getInitialData(): BackupData {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    accounts: structuredClone(defaultAccounts),
    categories: structuredClone(defaultCategories),
    transactions: [],
    settings: structuredClone(defaultSettings),
  };
}

export async function seedIfNeeded() {
  const data = readVaultData();
  if (data.accounts.length > 0 && data.categories.length > 0) return;
  await updateVaultData((current) => {
    if (current.accounts.length === 0) current.accounts = structuredClone(defaultAccounts);
    if (current.categories.length === 0) current.categories = structuredClone(defaultCategories);
  });
}

export async function getAllData() {
  const { accounts, categories, transactions, settings } = readVaultData();
  return { accounts, categories, transactions, settings };
}

export async function saveAccount(account: Account) {
  await updateVaultData((data) => {
    const index = data.accounts.findIndex((a) => a.id === account.id);
    if (index === -1) data.accounts.push(account);
    else data.accounts[index] = account;
  });
}

export async function deleteAccount(id: string) {
  await updateVaultData((data) => {
    if (data.transactions.some((t) => t.accountId === id || t.transferAccountId === id))
      throw new Error("Esta cuenta tiene movimientos asociados. No se puede borrar sin revisar el histórico.");
    data.accounts = data.accounts.filter((a) => a.id !== id);
  });
}

export async function saveCategory(category: Category) {
  await updateVaultData((data) => {
    const index = data.categories.findIndex((c) => c.id === category.id);
    if (index === -1) data.categories.push(category);
    else data.categories[index] = category;
  });
}

export async function deleteCategory(id: string) {
  await updateVaultData((data) => {
    if (data.transactions.some((t) => t.categoryId === id))
      throw new Error("La categoría está siendo utilizada por movimientos.");
    data.categories = data.categories.filter((c) => c.id !== id);
  });
}

export async function saveTransaction(txn: Transaction) {
  await updateVaultData((data) => {
    const index = data.transactions.findIndex((t) => t.id === txn.id);
    if (index < 0) data.transactions.push(txn);
    else data.transactions[index] = txn;
  });
}

function writeJournal(data:BackupData, next:Transaction[], label:string) {
  const record=createTransactionRecord(data.transactions,next,label);
  if(record)data.settings.transactionHistory=[record,...(data.settings.transactionHistory||[])].slice(0,20);
  data.transactions=next;
}
export async function saveTransactionEntry(txn: Transaction) {
  await updateVaultData(data=> {
    const existing=data.transactions.some(t=>t.id===txn.id);
    const next=applyTransactionEntry(data.transactions,{...txn,categoryConfirmed:txn.reviewed},data.accounts,data.categories);
    writeJournal(data,next,existing?"Editar movimiento":"Registrar movimiento");
  });
}
export async function saveTransactionEntries(txns:Transaction[]) {
  await updateVaultData(data=>{
    if(!txns.length||txns.length>20)throw new Error("Introduce entre 1 y 20 movimientos.");
    let next=data.transactions;
    for(const t of txns) {
      if(next.some(r=>r.id===t.id))throw new Error("Movimiento ya existente.");
      next=applyTransactionEntry(next,{...t,categoryConfirmed:true},data.accounts,data.categories);
    }
    writeJournal(data,next,"Registrar "+txns.length+" movimientos");
  });
}
export async function saveTransactions(txns: Transaction[]) {
  await updateVaultData((data) => {
    const ids = new Set(data.transactions.map((row) => row.id));
    const next=data.transactions.slice();
    for (const transaction of txns) {
      if (ids.has(transaction.id)) throw new Error("Identificador de movimiento duplicado.");
      if (isLikelyDuplicate(transaction,next)) throw new Error("Posible duplicado al guardar: "+transaction.description+". Revisa la selección.");
      ids.add(transaction.id);
      next.push(transaction);
    }
    writeJournal(data,next,"Importar "+txns.length+" movimientos");
  });
}
export async function changeTransactionCategories(ids:string[],categoryId:string) {
  await updateVaultData(data=>{
    const category=data.categories.find(c=>c.id===categoryId);
    if(!category)throw new Error("Categoría no encontrada.");
    writeJournal(data,bulkCategoryChange(data.transactions,ids,category),"Cambiar categoría de "+ids.length+" movimientos");
  });
}
export async function markTransactionsReviewed(ids:string[]) {
  await updateVaultData(data=>{
    const selected=new Set(ids);
    if (!selected.size||[...selected].some(id=>!data.transactions.some(t=>t.id===id))) throw new Error("Selección no válida.");
    const now=new Date().toISOString();
    writeJournal(data,data.transactions.map(t=>selected.has(t.id)?{...t,reviewed:true,categoryConfirmed:true,updatedAt:now}:t),"Confirmar "+ids.length+" movimientos");
  });
}
export async function undoLastTransactionChange() {
  await updateVaultData(data=>{
    const history=data.settings.transactionHistory||[];
    const record=history[0];
    if(!record)throw new Error("No hay modificaciones recientes que deshacer.");
    data.transactions=reverseTransactionRecord(data.transactions,record,data.accounts,data.categories);
    data.settings.transactionHistory=history.slice(1);
  });
}
export async function deleteTransaction(id:string) { await deleteTransactions([id]); }
export async function deleteTransactions(ids:string[]) {
  await updateVaultData(data=>{
    const expanded=new Set(ids);
    for(const row of data.transactions)if(expanded.has(row.id)&&row.transferPairId)expanded.add(row.transferPairId);
    writeJournal(data,data.transactions.filter(row=>!expanded.has(row.id)), "Eliminar "+expanded.size+" movimientos");
  });
}
export async function deleteAccountTransactions(accountId:string) {
  await updateVaultData(data=>{
    const expanded=new Set(data.transactions.filter(t=>t.accountId===accountId).map(t=>t.id));
    for(const row of data.transactions)if(expanded.has(row.id)&&row.transferPairId)expanded.add(row.transferPairId);
    writeJournal(data,data.transactions.filter(row=>!expanded.has(row.id)), "Borrar movimientos de una cuenta");
  });
}
export async function setQuickAccountPreference(id:string) {
  await updateVaultData(data=>{
    if(id&&!data.accounts.some(a=>a.active&&a.id===id))throw new Error("Cuenta habitual no válida.");
    const household={...data.settings.household};
    if(id)household.quickAccountId=id;else delete household.quickAccountId;
    data.settings.household=household;
  });
}
export async function saveSettings(settings: AppSettings) {
  await updateVaultData((data) => { data.settings = {...settings,...(data.settings.transactionHistory ? {transactionHistory:data.settings.transactionHistory}: {}), ...(data.settings.assistant ? {assistant:data.settings.assistant}: {})}; });
}


/** Import old, UNENCRYPTED JSON only into an already unlocked encrypted vault. */
export async function importLegacyBackup(value: unknown) {
  if (!value || typeof value !== "object") throw new Error("Copia antigua no válida.");
  const backup = value as Partial<BackupData>;
  if (
    backup.version !== 1 ||
    !Array.isArray(backup.accounts) ||
    !Array.isArray(backup.categories) ||
    !Array.isArray(backup.transactions) ||
    !backup.settings ||
    typeof backup.settings !== "object"
  ) throw new Error("La copia antigua no es compatible.");
  await updateVaultData((data) => {
    data.accounts = structuredClone(backup.accounts!);
    data.categories = structuredClone(backup.categories!);
    data.transactions = structuredClone(backup.transactions!);
    data.settings = structuredClone(backup.settings!);
  });
}

/** Apply explicitly confirmed reconciliation edits and keep the original records inside the encrypted vault. */
export async function applyReconciliation(record: import("../types").ReconciliationRecord) {
  await updateVaultData(data => {
    const account = data.accounts.find(a=>a.id===record.accountId);
    if (!account) throw new Error("Cuenta no encontrada.");
    for (const change of record.changes) {
      const row = change.before || change.after;
      if (!row || row.accountId!==record.accountId || row.date<record.from || row.date>record.to) throw new Error("Movimiento fuera del ámbito de conciliación.");
      const index=data.transactions.findIndex(t=>t.id===row.id);
      if (change.before && (index<0 || JSON.stringify(data.transactions[index])!==JSON.stringify(change.before))) throw new Error("Un movimiento cambió. Vuelve a analizar el extracto.");
      if (change.before?.transferPairId) throw new Error("Revisa las transferencias vinculadas desde Movimientos.");
      if (change.after) {
        if (change.after.id!==row.id || change.after.accountId!==record.accountId || change.after.date<record.from||change.after.date>record.to || !Number.isFinite(change.after.amount)||!change.after.amount) throw new Error("Corrección no válida.");
        if (index<0) data.transactions.push(change.after);
        else if (change.before) data.transactions[index]=change.after;
        else throw new Error("Movimiento ya existente.");
      } else if (index>=0) data.transactions.splice(index,1);
    }
    if(record.checkpointAfter) {
      const currentOpening=balanceAt(account,data.transactions,dayBefore(record.from));
      const currentMovementCents=data.transactions.filter(t=>t.accountId===account.id&&t.date>=record.from&&t.date<=record.to).reduce((sum,t)=>sum+cents(t.amount),0);
      if(cents(currentOpening)+currentMovementCents!==cents(record.checkpointAfter.balance))throw new Error("El saldo cambió durante la revisión. Analiza nuevamente el extracto.");
      if(account.reconciledDate && account.reconciledDate>record.to) throw new Error("Existe una conciliación posterior.");
      if (account.reconciledBalance!=null || account.reconciledDate) {
        record.checkpointBefore = {
          ...(account.reconciledBalance!=null?{balance:account.reconciledBalance}:{}),
          ...(account.reconciledDate?{date:account.reconciledDate}:{})
        };
      }
      account.reconciledBalance=record.checkpointAfter.balance;
      account.reconciledDate=record.checkpointAfter.date;
    }
    data.settings.reconciliationHistory=[record,...(data.settings.reconciliationHistory||[])];
  });
}
export async function undoReconciliation(id:string) {
  await updateVaultData(data=>{
    const history=data.settings.reconciliationHistory||[];
    const record=history[0];
    if(!record || record.id!==id) throw new Error("Deshaz las conciliaciones en orden, empezando por la última.");
    const account=data.accounts.find(a=>a.id===record.accountId);
    if(!account)throw new Error("Cuenta no encontrada.");
    for(const c of record.changes){
      const row=c.after||c.before!;
      const index=data.transactions.findIndex(t=>t.id===row.id);
      if(c.after && (index<0||JSON.stringify(data.transactions[index])!==JSON.stringify(c.after)))throw new Error("Un movimiento fue modificado después. No se puede deshacer de manera segura.");
      if(!c.after && index>=0)throw new Error("Movimiento restaurado previamente.");
      if(c.before){ if(index>=0)data.transactions[index]=c.before;else data.transactions.push(c.before); }
      else if(index>=0)data.transactions.splice(index,1);
    }
    if(record.checkpointAfter){
      if(account.reconciledDate!==record.checkpointAfter.date||account.reconciledBalance!==record.checkpointAfter.balance)throw new Error("El saldo conciliado cambió después.");
      delete account.reconciledBalance;delete account.reconciledDate;
      if(record.checkpointBefore?.balance!==undefined)account.reconciledBalance=record.checkpointBefore.balance;
      if(record.checkpointBefore?.date)account.reconciledDate=record.checkpointBefore.date;
    }
    data.settings.reconciliationHistory=history.slice(1);
  });
}

/** Single encrypted commit: no partial writes if any proposed instruction fails. */
export async function executeAssistantActions(actions:AgentAction[],snapshot:string,input:string) {
  let summaries:string[]=[];
  await updateVaultData(data=>{
    if(agentSnapshot(data)!==snapshot)throw new Error("Los datos han cambiado desde la propuesta. Vuelve a interpretarla antes de guardar.");
    const {next,summaries:result}=applyAgentActions(data,actions);
    summaries=result;
    data.accounts=next.accounts;data.categories=next.categories;data.transactions=next.transactions;data.settings=next.settings;
    const assistant=data.settings.assistant??{provider:"rules" as const,model:""};
    data.settings.assistant={...assistant,history:[...(assistant.history||[]),{input:input.slice(0,2000),reply:("Guardado:\n"+result.join("\n")).slice(0,4000)}].slice(-12)};
  });
  return summaries;
}
export async function saveAssistantConfig(config:AgentConfig) {
  await updateVaultData(data=>{data.settings.assistant={...data.settings.assistant,...config};});
}
export async function saveAssistantTurn(turn:AgentTurn) {
  await updateVaultData(data=>{
    const a=data.settings.assistant??{provider:"rules" as const,model:""};
    data.settings.assistant={...a,history:[...(a.history||[]),{input:turn.input.slice(0,2000),reply:turn.reply.slice(0,4000)}].slice(-12)};
  });
}
export async function clearAssistantHistory() {
  await updateVaultData(data=>{if(data.settings.assistant)data.settings.assistant.history=[];});
}
