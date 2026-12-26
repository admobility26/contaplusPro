import type {
  Account,
  AppSettings,
  Category,
  HouseholdBudget,
  ImportCandidate,
  PlannedPayment,
  Transaction,
  TxType,
} from "../types";
import { classify } from "./finance";
import { merchantKey, learnedCategory } from "./classification";
export { merchantKey } from "./classification";
import { parseBankAmount, parseBankDate } from "./bank-parser";

export const cents = (n: number) => Math.round(n * 100);
export const money = (n: number) => cents(n) / 100;
export const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function shiftMonth(month: string, delta: number) {
  const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 1);
  return localDate(d).slice(0, 7);
}
export function monthDiff(a: string, b: string) {
  return (
    (Number(a.slice(0, 4)) - Number(b.slice(0, 4))) * 12 +
    Number(a.slice(5, 7)) -
    Number(b.slice(5, 7))
  );
}
export function validDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return parseBankDate(s.split("-").reverse().join("/")) === s;
}
export function dayBefore(s: string) {
  const d = new Date(s + "T12:00:00");
  d.setDate(d.getDate() - 1);
  return localDate(d);
}
const median = (n: number[]) => {
  const sorted = n.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return !sorted.length
    ? 0
    : sorted.length % 2
      ? sorted[mid]!
      : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
export function balanceAt(a: Account, rows: Transaction[], date: string) {
  if (a.reconciledDate && a.reconciledDate <= date && a.reconciledBalance != null) {
    return money(
      a.reconciledBalance +
        rows
          .filter((t) => t.accountId === a.id && t.date > a.reconciledDate! && t.date <= date)
          .reduce((s, t) => s + t.amount, 0),
    );
  }
  return money(
    a.openingBalance +
      rows.filter((t) => t.accountId === a.id && t.date <= date).reduce((s, t) => s + t.amount, 0),
  );
}
export interface DraftEntry {
  description: string;
  amount: number | null;
  type: TxType | "";
  accountId: string;
  transferAccountId: string;
  categoryId: string;
  date: string;
  installmentCount: number;
  plan: boolean;
  warning: string;
}
/** Local, conservative Spanish entry parser. Never writes; ambiguous values remain editable/unset. */
export function parseEntry(
  input: string,
  accounts: Account[],
  categories: Category[],
  history: Transaction[],
  date = localDate(),
): DraftEntry {
  const countWords:Record<string,string>={una:"1",un:"1",dos:"2",tres:"3",cuatro:"4",cinco:"5",seis:"6",siete:"7",ocho:"8",nueve:"9",diez:"10",once:"11",doce:"12"};
  input=input.replace(/\b(una|un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\s+(cuotas?|plazos?|meses)\b/gi,(_,word:string,unit:string)=>countWords[word.toLowerCase()]+" "+unit);
  const norm = normalize(input);
  const dateMatch = input.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/);
  const givenDate = dateMatch
    ? validDate(dateMatch[0])
      ? dateMatch[0]
      : parseBankDate(dateMatch[0])
    : /\bayer\b/.test(norm)
      ? dayBefore(date)
      : date;
  const noDate = dateMatch ? input.replace(dateMatch[0], " ") : input;
  const installment = norm.match(/\b(\d{1,3})\s*(?:cuotas|plazos|meses)\b/);
  const plan =
    Boolean(installment) ||
    /\b(?:previsto|prevista|vencimiento|pagare|tengo que pagar|voy a pagar)\b/.test(norm) ||
    Boolean(givenDate && givenDate > date);
  const withoutCount = noDate.replace(/\b\d{1,3}\s*(?:cuotas|plazos|meses)\b/i, " ");
  const explicit = [
    ...withoutCount.matchAll(
      /([+-]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?)\s*(?:€|euros?\b)/gi,
    ),
  ];
  const plain = [...withoutCount.matchAll(/(?<![\w/])([+-]?\d+(?:[,.]\d{1,2})?)(?![\w/])/g)];
  const match =
    explicit.length === 1
      ? explicit[0]
      : !explicit.length && plain.length === 1
        ? plain[0]
        : undefined;
  const raw = match?.[1] || "";
  const value = raw
    ? parseBankAmount(
        /^[-+]?\s*\d{1,3}(?:\.\d{3})+$/.test(raw.trim()) ? raw.replace(/\./g, "") : raw,
      )
    : NaN;
  let type: DraftEntry["type"] =
    /\b(?:traspaso|traspasado|transferido|transferencia interna|transferencia entre)\b/.test(norm)
      ? "transfer"
      : /\b(?:cobrado|cobro|ingreso|ingresado|recibido|reembolso|devolucion|abono)\b/.test(
            norm,
          )
        ? "income"
        : /\b(?:gastado|gasto|pagado|pago|comprado|compra|pagare|pagar|recibo|vencimiento)\b/.test(
              norm,
            ) ||
            plan ||
            value < 0
          ? "expense"
          : /\bnomina\b/.test(norm) ? "income" : "";
  const choices = accounts
    .filter(
      (a) =>
        a.active &&
        normalize(a.name).length >= 2 &&
        (" " + norm + " ").includes(" " + normalize(a.name) + " "),
    )
    .sort((a, b) => norm.indexOf(normalize(a.name)) - norm.indexOf(normalize(b.name)));
  const filtered = choices.filter(
    (a) =>
      !choices.some(
        (b) =>
          b.id !== a.id &&
          normalize(b.name).includes(normalize(a.name)) &&
          normalize(b.name) !== normalize(a.name),
      ),
  );
  const chosen =
    type === "transfer"
      ? filtered.length === 2
        ? filtered[0]
        : undefined
      : filtered.length === 1
        ? filtered[0]
        : undefined;
  const destination = type === "transfer" && filtered.length === 2 ? filtered[1] : undefined;
  let description = withoutCount;
  if (match) description = description.replace(match[0], " ");
  for (const a of filtered)
    description = description.replace(
      new RegExp(a.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
      " ",
    );
  description = description
    .replace(
      /(?<![\p{L}\p{N}_])(?:he|ayer|hoy|gastado|gasto|he pagado|pagado|pago|comprado|compra|cobrado|cobro|ingresado|ingreso|traspasado|traspaso|transferido|transferencia interna|tengo que pagar|voy a pagar|pagaré|con|desde|hacia|para|de|la|el|en|a|por|del|al|tarjeta|cuenta)(?![\p{L}\p{N}_])/giu,
      " ",
    )
    .replace(/\s+/g, " ")
    .replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, "")
    .trim();
  if (type === "transfer") description = "Transferencia interna";
  if(!type && Number.isFinite(value) && value!==0 && description) {
    const historicalExpense=learnedCategory(description,"expense",categories,history);
    const historicalIncome=learnedCategory(description,"income",categories,history);
    const defaultExpense=classify(description,-Math.abs(value),categories);
    if(historicalExpense&&!historicalIncome || !historicalIncome&&defaultExpense?.type==="expense"&&defaultExpense.id!=="exp-other")type="expense";
    else if(historicalIncome&&!historicalExpense)type="income";
  }
  const signed = type === "income" ? Math.abs(value) : -Math.abs(value);
  let category = type
    ? classify(description + " " + (type === "income" ? norm : ""), signed, categories)
    : undefined;
  const learned = learnedCategory(description, type, categories, history);
  if (learned) category = learned;
  if (type === "transfer")
    category =
      categories.find((c) => c.id === "transfer") || categories.find((c) => c.type === "transfer");
  if (category?.type !== type) category = undefined;
  const warnings = [];
  if (!Number.isFinite(value) || value === 0) warnings.push("indica un único importe");
  if (!type) warnings.push("indica si es ingreso o gasto");
  if (!chosen) warnings.push("elige la cuenta o tarjeta");
  if (type === "transfer" && !destination) warnings.push("elige el destino");
  if (!givenDate) warnings.push("comprueba la fecha");
  if (plan) warnings.push("es una previsión; no modifica el saldo");
  return {
    description,
    amount: Number.isFinite(value) && value !== 0 ? Math.abs(value) : null,
    type,
    accountId: chosen?.id || "",
    transferAccountId: destination?.id || "",
    categoryId: category?.id || "",
    date: givenDate,
    installmentCount: installment ? Number(installment[1]) : 1,
    plan,
    warning: warnings.join(" · "),
  };
}
export function paymentOccurs(p: PlannedPayment, month: string) {
  const diff = monthDiff(month, p.firstDate);
  return (
    diff >= 0 &&
    p.intervalMonths >= 1 &&
    diff % p.intervalMonths === 0 &&
    (p.count === null || diff / p.intervalMonths < p.count)
  );
}
function planMatches(t: Transaction, p: PlannedPayment) {
  return (
    t.accountId === p.accountId &&
    t.categoryId === p.categoryId &&
    merchantKey(t.merchant || t.description) === merchantKey(p.description)
  );
}
export interface RecurringItem {
  key: string;
  description: string;
  accountId: string;
  categoryId: string;
  amount: number;
  lastAmount: number;
  lastDate: string;
  cadence: number;
  nextMonth: string;
  difference: number;
  count: number;
}
export function detectRecurring(rows: Transaction[], through: string): RecurringItem[] {
  const groups = new Map<string, Transaction[]>();
  for (const t of rows) {
    if (
      t.type !== "expense" ||
      t.excluded ||
      t.date > through ||
      t.installmentEnabled ||
      t.amount >= 0
    )
      continue;
    const merchant = merchantKey(t.merchant || t.description);
    if (merchant.length < 3) continue;
    const key = [t.accountId, t.categoryId, merchant].join("|");
    groups.set(key, [...(groups.get(key) || []), t]);
  }
  const recurring: RecurringItem[] = [];
  for (const [key, items] of groups) {
    items.sort((a, b) => a.date.localeCompare(b.date));
    const last = items[items.length - 1]!;
    if (items.length < 2) continue;
    const gaps = items.slice(1).map((t, i) => monthDiff(t.date, items[i]!.date));
    const cadence = gaps[0]!;
    if (![1, 2, 3, 6, 12].includes(cadence) || gaps.some((g) => g !== cadence)) continue;
    if (cadence !== 12 && items.length < 3) continue;
    if (monthDiff(through, last.date) > cadence + 1) continue; // stale
    const base = money(median(items.slice(0, -1).map((t) => -t.amount)));
    const lastAmount = money(-last.amount);
    recurring.push({
      key,
      description: last.merchant || last.description,
      accountId: last.accountId,
      categoryId: last.categoryId,
      amount: money(median(items.map((t) => -t.amount))),
      lastAmount,
      lastDate: last.date,
      cadence,
      nextMonth: shiftMonth(last.date.slice(0, 7), cadence),
      difference: money(lastAmount - base),
      count: items.length,
    });
  }
  return recurring.sort((a, b) => b.amount / b.cadence - a.amount / a.cadence);
}
export function projectBudget(
  rows: Transaction[],
  categories: Category[],
  settings: AppSettings,
  month: string,
  through = localDate(),
) {
  const cfg: HouseholdBudget = settings.household || {};
  const plans = (cfg.planned || []).filter(
    (p) =>
      p.amount > 0 &&
      validDate(p.firstDate) &&
      Number.isInteger(p.intervalMonths) &&
      p.intervalMonths > 0,
  );
  // Only months before the selected/current month; no assumed empty months or incomplete current month.
  const cutoff = month < through.slice(0, 7) ? month : through.slice(0, 7);
  const historical = [
    ...new Set(
      rows
        .filter((t) => !t.excluded && t.type !== "transfer" && t.date.slice(0, 7) < cutoff)
        .map((t) => t.date.slice(0, 7)),
    ),
  ]
    .sort()
    .slice(-12);
  const expenseRows = rows.filter((t) => t.type === "expense" && !t.excluded && t.amount < 0);
  const recurring = detectRecurring(rows, through);
  const automatic = recurring.filter(
    (r) =>
      !plans.some(
        (p) =>
          p.accountId === r.accountId &&
          p.categoryId === r.categoryId &&
          merchantKey(p.description) === merchantKey(r.description),
      ),
  );
  const matchesAutomatic = (t: Transaction) =>
    automatic.some(
      (r) =>
        r.accountId === t.accountId &&
        r.categoryId === t.categoryId &&
        merchantKey(r.description) === merchantKey(t.merchant || t.description),
    );
  const matched = (t: Transaction) =>
    plans.some((p) => planMatches(t, p)) || t.installmentEnabled || matchesAutomatic(t);
  const incomeHistory = historical.map((m) =>
    rows
      .filter((t) => t.type === "income" && !t.excluded && t.date.startsWith(m))
      .reduce((s, t) => s + t.amount, 0),
  );
  const income = money(cfg.income ?? (incomeHistory.length ? median(incomeHistory) : 0));
  const estimate = (categoryId: string) =>
    money(
      cfg.categories?.[categoryId] ??
        median(
          historical.map((m) =>
            expenseRows
              .filter((t) => t.categoryId === categoryId && t.date.startsWith(m) && !matched(t))
              .reduce((s, t) => s - t.amount, 0),
          ),
        ),
    );
  const expenses = categories.filter((c) => c.type === "expense");
  // Existing installment rows: infer future quota only from latest explicit ordinal per exact merchant/account/count.
  const installmentGroups = new Map<string, Transaction>();
  for (const t of expenseRows.filter(
    (t) => t.installmentEnabled && t.installmentCount && t.installmentNumber && t.date <= through,
  )) {
    if (plans.some((p) => planMatches(t, p))) continue;
    const key = [
      t.accountId,
      t.categoryId,
      merchantKey(t.merchant || t.description),
      t.installmentCount,
    ].join("|");
    const prior = installmentGroups.get(key);
    if (
      !prior ||
      t.date > prior.date ||
      (t.date === prior.date && t.installmentNumber! > prior.installmentNumber!)
    )
      installmentGroups.set(key, t);
  }
  const dayInMonth = (m:string, date:string) => {
    const limit=new Date(Number(m.slice(0,4)),Number(m.slice(5,7)),0).getDate();
    return m+"-"+String(Math.min(limit,Math.max(1,Number(date.slice(8,10))||1))).padStart(2,"0");
  };
  const schedules = (m:string) => {
    const entries:ScheduledObligation[]=[];
    for (const p of plans.filter(p=>paymentOccurs(p,m))) {
      const index=monthDiff(m,p.firstDate)/p.intervalMonths;
      entries.push({id:p.id+"-"+m,description:p.description,date:dayInMonth(m,p.firstDate),
        accountId:p.accountId,categoryId:p.categoryId,amount:money(p.count!==null && index===p.count-1 ? p.finalAmount??p.amount : p.amount),
        remaining:0,kind:"plan",...(p.count!==null ? {ordinal:index+1,count:p.count}: {})});
    }
    for (const r of automatic.filter(r=>monthDiff(m,r.lastDate)%r.cadence===0)) {
      entries.push({id:"rec-"+r.key+"-"+m,description:r.description,date:dayInMonth(m,r.lastDate),
        accountId:r.accountId,categoryId:r.categoryId,amount:r.amount,remaining:0,kind:"recurring"});
    }
    for (const t of installmentGroups.values()) {
      const delta=monthDiff(m,t.statementMonth||t.date);
      if(delta>0 && delta<=t.installmentCount!-t.installmentNumber!)
        entries.push({id:"cuota-"+t.id+"-"+m,description:t.merchant||t.description,date:dayInMonth(m,t.date),
          accountId:t.accountId,categoryId:t.categoryId,amount:Math.abs(t.amount),remaining:0,kind:"installment",
          ordinal:t.installmentNumber!+delta,count:t.installmentCount!});
    }
    return entries.sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  };
  const compute = (m: string) => {
    const payments=schedules(m);
    const items=expenses.map((c) => {
      const currentRows = expenseRows.filter((t) => t.categoryId === c.id && t.date.startsWith(m));
      const actual=money(currentRows.reduce((s,t)=>s-t.amount,0));
      const categoryPayments=payments.filter(p=>p.categoryId===c.id);
      const plan=money(categoryPayments.reduce((s,p)=>s+p.amount,0));
      const base=estimate(c.id);
      const matchedIds = new Set<string>();
      const credits=new Map<string,number>();
      for(const p of categoryPayments) {
        const key=p.accountId+"|"+merchantKey(p.description);
        if(!credits.has(key)) {
          const covered=currentRows.filter(t=>t.accountId+"|"+merchantKey(t.merchant||t.description)===key);
          for(const row of covered) matchedIds.add(row.id);
          credits.set(key,covered.reduce((s,t)=>s-t.amount,0));
        }
        const available=credits.get(key)||0;
        const covered=Math.min(p.amount,available);
        p.remaining=money(Math.max(0,p.amount-covered));
        credits.set(key,money(available-covered));
      }
      const outstanding=money(categoryPayments.reduce((s,p)=>s+p.remaining,0));
      const baseSpent=currentRows.filter(t=>!matched(t)&&!matchedIds.has(t.id)).reduce((s,t)=>s-t.amount,0);
      const pendingBase=money(Math.max(0,base-baseSpent));
      const totalForecast=money(actual+outstanding+pendingBase);
      return {id:c.id,name:c.name,essential:c.essential,budget:money(base+plan),base,plan,actual,
        delta:money(actual-base-plan),forecast:totalForecast,pendingScheduled:outstanding,pendingBase};
    });
    return {items,payments:payments.filter(p=>expenses.some(c=>c.id===p.categoryId))};
  };
  const monthly = compute(month).items;
  const actualIncome = money(
    rows
      .filter((t) => t.type === "income" && !t.excluded && t.date.startsWith(month))
      .reduce((s, t) => s + t.amount, 0),
  );
  const forecast = Array.from({ length: 12 }, (_, i) => {
    const m = shiftMonth(month, i);
    const {items,payments} = compute(m);
    // Actual spending already made never disappears; use at least actual per category.
    const expense = money(items.reduce((s, c) => s + c.forecast, 0));
    const planned = money(items.reduce((s, c) => s + c.plan, 0));
    return {month:m,income,expense,planned,margin:money(income-expense),payments,
      pendingScheduled:money(items.reduce((s,c)=>s+c.pendingScheduled,0)),
      pendingBase:money(items.reduce((s,c)=>s+c.pendingBase,0))};
  });
  const meaningful =
    (historical.length >= 2 && incomeHistory.some((v) => v > 0)) ||
    (cfg.income !== undefined && cfg.confirmedComplete === true);
  const alerts = monthly.filter(
    (c) =>
      c.delta >= Math.max(15, c.budget * 0.15) &&
      (historical.length >= 2 || cfg.categories?.[c.id] !== undefined),
  );
  const recurringAlerts = recurring.filter(
    (r) => Math.abs(r.difference) >= Math.max(5, r.amount * 0.15),
  );
  const actualExpense = money(monthly.reduce((s, c) => s + c.actual, 0));
  const budgetExpense = money(monthly.reduce((s, c) => s + c.budget, 0));
  const forecastMargin = forecast[0]!.margin;
  const recommendations = alerts
    .filter((c) => !c.essential)
    .sort((a, b) => b.delta - a.delta)
    .map(
      (c) =>
        `Revisa ${c.name}: ${c.delta.toFixed(2)} € por encima del presupuesto. Comprueba si es puntual antes de subir el límite.`,
    );
  if (meaningful && forecastMargin < 0)
    recommendations.unshift(
      "La previsión del mes es negativa. Revisa gastos opcionales y pagos pendientes antes de comprometer nuevas cuotas.",
    );
  return {
    historical,
    income,
    actualIncome,
    actualExpense,
    budgetExpense,
    monthly,
    forecast,
    forecastMargin,
    meaningful,
    alerts,
    recurring,
    recurringAlerts,
    recommendations,
  };
}

export interface ScheduledObligation {
  id:string; description:string; date:string; accountId:string; categoryId:string; amount:number;
  remaining:number; kind:"plan"|"recurring"|"installment"; ordinal?:number; count?:number;
}

export type MatchKind = "exact" | "possible" | "missing" | "ambiguous";
export interface StatementMatch {
  row: ImportCandidate;
  kind: MatchKind;
  transaction?: Transaction;
  options: Transaction[];
}
export function reconcileStatement(
  accountId: string,
  from: string,
  to: string,
  opening: number,
  closing: number,
  rows: ImportCandidate[],
  ledger: Transaction[],
) {
  const scoped = ledger.filter((t) => t.accountId === accountId && t.date >= from && t.date <= to);
  const statement = rows.filter((t) => t.accountId === accountId && t.date >= from && t.date <= to);
  const used = new Set<string>();
  const matches: StatementMatch[] = statement.map((row) => {
    const exact = scoped.filter(
      (t) =>
        !used.has(t.id) &&
        t.date === row.date &&
        cents(t.amount) === cents(row.amount) &&
        normalize(t.description) === normalize(row.description),
    );
    if (exact.length) {
      used.add(exact[0]!.id);
      return { row, kind: "exact", transaction: exact[0]!, options: exact };
    }
    return { row, kind: "missing", options: [] };
  });
  const candidatesFor = (r: ImportCandidate) =>
    scoped.filter(
      (t) =>
        !used.has(t.id) &&
        ((t.date === r.date &&
          merchantKey(t.description) !== "" &&
          merchantKey(t.description) === merchantKey(r.description)) ||
          (cents(t.amount) === cents(r.amount) &&
            Math.abs(Date.parse(t.date) - Date.parse(r.date)) <= 3 * 86400000)),
    );
  // Only one-to-one unique suggestions. Ambiguous/many-to-one matches remain unpaired.
  const options = matches.map((m) => (m.kind === "missing" ? candidatesFor(m.row) : []));
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!,
      opts = options[i]!;
    if (m.kind !== "missing" || !opts.length) continue;
    const t = opts[0]!;
    if (
      opts.length === 1 &&
      options.filter((list) => list.some((x) => x.id === t.id)).length === 1
    ) {
      m.kind = "possible";
      m.transaction = t;
      m.options = opts;
      used.add(t.id);
    } else {
      m.kind = "ambiguous";
      m.options = opts;
    }
  }
  const unmatched = scoped.filter((t) => !used.has(t.id));
  const sum = (tx: { amount: number }[]) => tx.reduce((s, t) => s + cents(t.amount), 0);
  const expected = (cents(opening) + sum(scoped)) / 100;
  const extracted = (cents(opening) + sum(statement)) / 100;
  return {
    matches,
    unmatched,
    outOfRange: rows.length - statement.length,
    expected,
    extracted,
    difference: (cents(closing) - cents(expected)) / 100,
    statementDifference: (cents(closing) - cents(extracted)) / 100,
  };
}
