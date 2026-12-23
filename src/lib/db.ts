import type { Account, AppSettings, BackupData, Category, Transaction } from "../types";
import { defaultAccounts, defaultCategories, defaultSettings } from "./defaults";
import { readVaultData, updateVaultData } from "./secure-vault";
import { balanceAt, dayBefore, cents } from "./household";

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

const norm = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

export async function saveTransactionEntry(txn: Transaction) {
  await updateVaultData((data) => {
    const existing = data.transactions.find((row) => row.id === txn.id);
    const effectiveAmount =
      txn.type === "transfer" && txn.transferAccountId ? -Math.abs(txn.amount) : txn.amount;
    const duplicate = data.transactions.some((row) =>
      row.id !== txn.id &&
      row.id !== existing?.transferPairId &&
      row.accountId === txn.accountId &&
      row.date === txn.date &&
      Math.abs(row.amount - effectiveAmount) < 0.005 &&
      norm(row.description) === norm(txn.description),
    );
    if (duplicate) throw new Error("Ya existe un movimiento igual en esta cuenta y fecha.");
    const updated = data.transactions.filter((row) =>
      row.id !== txn.id && row.id !== existing?.transferPairId,
    );
    if (txn.type === "transfer" && txn.transferAccountId) {
      if (txn.transferAccountId === txn.accountId)
        throw new Error("La cuenta de destino debe ser diferente de la de origen.");
      const pairId = existing?.transferPairId || txn.transferPairId || crypto.randomUUID();
      const time = new Date().toISOString();
      updated.push({
        ...txn,
        amount: -Math.abs(txn.amount),
        categoryId: "transfer",
        transferPairId: pairId,
        updatedAt: time,
      });
      updated.push({
        ...txn,
        id: pairId,
        accountId: txn.transferAccountId,
        transferAccountId: txn.accountId,
        transferPairId: txn.id,
        amount: Math.abs(txn.amount),
        categoryId: "transfer",
        source: "manual",
        createdAt: existing?.createdAt || time,
        updatedAt: time,
      });
    } else {
      const clean = { ...txn };
      delete clean.transferPairId;
      updated.push(clean);
    }
    data.transactions = updated;
  });
}

export async function saveTransactions(txns: Transaction[]) {
  await updateVaultData((data) => {
    const ids = new Set(data.transactions.map((row) => row.id));
    for (const transaction of txns) {
      if (ids.has(transaction.id)) throw new Error("Identificador de movimiento duplicado.");
      ids.add(transaction.id);
      data.transactions.push(transaction);
    }
  });
}

export async function deleteTransaction(id: string) {
  await updateVaultData((data) => {
    const row = data.transactions.find((t) => t.id === id);
    const ids = new Set([id, ...(row?.transferPairId ? [row.transferPairId] : [])]);
    data.transactions = data.transactions.filter((t) => !ids.has(t.id));
  });
}

export async function deleteTransactions(ids: string[]) {
  await updateVaultData((data) => {
    const expanded = new Set(ids);
    for (const row of data.transactions) {
      if (expanded.has(row.id) && row.transferPairId) expanded.add(row.transferPairId);
    }
    data.transactions = data.transactions.filter((row) => !expanded.has(row.id));
  });
}

export async function deleteAccountTransactions(accountId: string) {
  await updateVaultData((data) => {
    const expanded = new Set(data.transactions.filter((t) => t.accountId === accountId).map((t) => t.id));
    for (const row of data.transactions) {
      if (expanded.has(row.id) && row.transferPairId) expanded.add(row.transferPairId);
    }
    data.transactions = data.transactions.filter((row) => !expanded.has(row.id));
  });
}

export async function saveSettings(settings: AppSettings) {
  await updateVaultData((data) => { data.settings = settings; });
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
