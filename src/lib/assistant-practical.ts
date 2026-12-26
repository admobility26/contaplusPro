import type { Account, AppSettings, Category, Transaction, TxType } from "../types";
import { balanceAt, localDate, money, normalize, parseEntry, projectBudget, validDate, type DraftEntry } from "./household";
import { classify } from "./finance";
import { learnedCategory } from "./classification";
import { parseBankAmount, parseBankDate } from "./bank-parser";

const amountPattern=/(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?\s*(?:€|euros?\b)/gi;
const hasMoney=(s:string)=>Boolean(s.match(amountPattern));
export function parseBatch(input:string, accounts:Account[], categories:Category[], history:Transaction[], date=localDate()) {
  // Clear delimiters, and conjunctions only when both sides contain explicit money.
  const chunks=input.split(/[;\n]+/).map(s=>s.trim()).filter(Boolean);
  const parts:string[]=[];
  for(const chunk of chunks) {
    const pieces=chunk.split(/\s+y\s+(?=(?:he\s+|gastado\s+|pagado\s+|cobrado\s+|comprado\s+|otros?\s+)*[+-]?\d)/i);
    if(pieces.length>1 && pieces.every(hasMoney)) parts.push(...pieces);
    else parts.push(chunk);
  }
  if (parts.length<2 || parts.length>20 || !parts.every(hasMoney)) return [];
  // Recognise a shared account only when the text explicitly says all/both.
  const last=parts[parts.length-1]!;
  const shared=last.match(/[, ]+(?:los dos|las dos|ambos|ambas|todos|todas|todo)\s+(?:con|en|desde|de)\s+(.+)$/i);
  let sharedAccount="";
  if(shared) {
    const n=normalize(shared[1]!);
    const matches=accounts.filter(a=>a.active && (n===normalize(a.name) || n=== "la "+normalize(a.name) || n==="el "+normalize(a.name) || n==="tarjeta "+normalize(a.name)));
    if(matches.length===1) {sharedAccount=matches[0]!.id; parts[parts.length-1]=last.slice(0,shared.index).trim();}
  }
  const inferredFirstDate=parseEntry(parts[0]!,accounts,categories,history,date).date;
  let previousType: TxType|""="";
  return parts.map((raw,i)=>{
    const d=parseEntry(raw,accounts,categories,history,date);
    // In a single coordinated phrase, inherit an explicitly stated expense/income type, not a transfer.
    const hasOwnDate=/\b(?:ayer|hoy)\b/i.test(raw)||/\d{1,2}[/\-]\d{1,2}[/\-]\d{2,4}|\d{4}-\d{2}-\d{2}/.test(raw);
    if(!d.type && chunks.length===1 && previousType && previousType!=="transfer") {
      d.type=previousType;
      d.categoryId=(learnedCategory(d.description,d.type,categories,history)||classify(d.description,d.type==="expense"?-(d.amount||1):d.amount||1,categories))?.id||"";
    }
    if(d.type)previousType=d.type;
    if(i>0 && chunks.length===1 && !hasOwnDate && inferredFirstDate) d.date=inferredFirstDate;
    if(sharedAccount && !d.accountId && d.type!=="transfer") d.accountId=sharedAccount;
    return {raw,draft:d};
  });
}

/** Only an unambiguous TOTAL line is used; subtotal, cash tendered and taxes never become expenses. */
export function receiptDraft(text:string, accounts:Account[], categories:Category[], history:Transaction[]):DraftEntry {
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const totals:number[]=[];
  for (const line of lines) {
    const n=normalize(line);
    if(!/^(?:total(?:\s+(?:a pagar|ticket|compra|eur|euros|importe))?|importe total)\b/.test(n) ||
       /subtotal|iva|impuesto|descuento|ahorro|entregado|cambio|base imponible|total articulos/.test(n)) continue;
    const matches=[...line.matchAll(/(?<![\d])(?:\d{1,3}(?:\.\d{3})+|\d+)[,.]\d{2}(?!\d)/g)];
    if(matches.length===1) {const amount=parseBankAmount(matches[0]![0]);if(Number.isFinite(amount)&&amount>0)totals.push(amount);}
  }
  const unique=[...new Set(totals)];
  const dates=[...new Set((text.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g)||[]).map(parseBankDate).filter(d=>validDate(d)&&d<=localDate()))];
  const header=lines.slice(0,5).find(s=>/\p{L}{3}/u.test(s)&&!/[0-9]{3,}|\b(?:ticket|factura|cif|nif|fecha|hora|www|tel)\b/i.test(s));
  const description=header?.slice(0,100)||"Ticket";
  const category=learnedCategory(description,"expense",categories,history)||classify(description,-(unique[0]||1),categories);
  return {description,amount:unique.length===1?unique[0]!:null,type:"expense",accountId:"",transferAccountId:"",categoryId:category?.type==="expense"?category.id:"",date:dates.length===1?dates[0]!:"",installmentCount:1,plan:false,warning:"Ticket leído por OCR: verifica comercio, fecha e importe con la imagen. Si falta algún campo, complétalo a mano."};
}

export function spendingOverview(accounts:Account[], rows:Transaction[], categories:Category[], settings:AppSettings, today=localDate()) {
  const report=projectBudget(rows,categories,settings,today.slice(0,7),today);
  const active=accounts.filter(a=>a.active);
  const cash=money(active.filter(a=>["checking","cash","paypal"].includes(a.type)).reduce((s,a)=>s+balanceAt(a,rows,today),0));
  const savings=money(active.filter(a=>a.type==="savings").reduce((s,a)=>s+balanceAt(a,rows,today),0));
  const cardReserve=money(active.filter(a=>a.type==="credit").reduce((s,a)=>s+Math.max(0,a.outstandingBalance??-balanceAt(a,rows,today)),0));
  const reserve=money(Math.max(0,settings.monthlySavingsTarget||0));
  const remaining=money(report.monthly.reduce((s,c)=>s+Math.max(0,c.forecast-c.actual),0));
  const balance=money(cash-remaining-reserve-cardReserve);
  const lastDay=new Date(Number(today.slice(0,4)),Number(today.slice(5,7)),0).getDate();
  const days=Math.max(1,lastDay-Number(today.slice(8,10))+1);
  return {report,cash,savings,cardReserve,reserve,remaining,balance,available:report.meaningful?Math.max(0,balance):null,
    daily:report.meaningful?money(Math.max(0,balance)/days):null, days};
}

export function simulatePurchase(report:ReturnType<typeof projectBudget>, total:number,count:number,startMonth:string, savingsTarget:number) {
  if (!Number.isFinite(total)||total<=0||!Number.isSafeInteger(Math.round(total*100))||!Number.isInteger(count)||count<1||count>120||!/^\d{4}-\d{2}$/.test(startMonth)||!validDate(startMonth+"-01")) return null;
  const totalCents=Math.round(total*100);
  if(totalCents<count)return null;
  const base=Math.floor(totalCents/count), last=totalCents-base*(count-1);
  const start=Number(startMonth.slice(0,4))*12+Number(startMonth.slice(5,7));
  const rows=report.forecast.map(p=>{
    const delta=Number(p.month.slice(0,4))*12+Number(p.month.slice(5,7))-start;
    const quota=delta<0||delta>=count?0:(delta===count-1?last:base)/100;
    return {...p,quota,after:money(p.margin-quota-Math.max(0,savingsTarget||0))};
  });
  return {quota:base/100,last:last/100,count,rows,negative:rows.filter(p=>p.quota>0&&p.after<0).length,
    outside:Math.max(0,count-rows.filter(p=>p.quota>0).length)};
}

/** A habitual account is a visible default, never a guess when an account was mentioned. */
export function applyHabitualAccount(d:DraftEntry,raw:string,accounts:Account[],preferred:string):DraftEntry {
  const n=normalize(raw);
  if(d.accountId||d.type==="transfer"||!accounts.some(a=>a.active&&a.id===preferred)||
    /\b(?:visa|mastercard|tarjeta|paypal|efectivo|cuenta)\b/.test(n)||
    accounts.some(a=>normalize(a.name)&&(" "+n+" ").includes(" "+normalize(a.name)+" ")))return d;
  return {...d,accountId:preferred};
}
