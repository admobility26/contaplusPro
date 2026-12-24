import { z } from "zod";
import type { Account, AccountType, AppSettings, BackupData, Category, PlannedPayment, Transaction, TxType } from "../types";
import { balanceAt, detectRecurring, localDate, money, normalize, parseEntry, projectBudget, validDate } from "./household";
import { applyHabitualAccount, parseBatch, simulatePurchase, spendingOverview } from "./assistant-practical";
import { learnedCategory } from "./classification";
import { applyTransactionEntry, editSource } from "./transaction-entry";
import { createTransactionRecord } from "./transaction-history";
import { euro } from "./finance";

const str=z.string().max(160), num=z.number().finite().nullable();
const types=z.enum(["expense","income","transfer",""]);
export const accountKinds=["checking","savings","credit","mortgage","loan","cash","paypal"] as const;
export const accountKindLabels:Record<AccountType,string>={checking:"Cuenta corriente",savings:"Ahorro / fondo",credit:"Tarjeta de crédito",mortgage:"Hipoteca",loan:"Préstamo",cash:"Efectivo",paypal:"PayPal"};
const txFields={name:str,kind:types,amount:num,date:str,account:str,destination:str,category:str,notes:str};
export const agentActionSchema=z.discriminatedUnion("op",[
 z.object({op:z.literal("create_account"),name:str,kind:z.enum(accountKinds),amount:num,institution:str,destination:str,billingDay:num}).strict(),
 z.object({op:z.literal("rename_account"),account:str,name:str}).strict(),
 z.object({op:z.literal("set_opening_balance"),account:str,amount:num}).strict(),
 z.object({op:z.literal("archive_account"),account:str}).strict(),
 z.object({op:z.literal("create_category"),name:str,kind:z.enum(["expense","income","transfer"]),essential:z.boolean()}).strict(),
 z.object({op:z.literal("record"),...txFields}).strict(),
 z.object({op:z.literal("edit_movement"),reference:str,...txFields}).strict(),
 z.object({op:z.literal("budget"),kind:z.enum(["income","savings","category"]),category:str,amount:num}).strict(),
 z.object({op:z.literal("plan"),name:str,amount:num,date:str,account:str,category:str,count:num,interval:num,recurring:z.boolean()}).strict(),
]);
export const queryKinds=["none","balances","month","annual","savings","spending","recurring","upcoming","simulate","reconcile","import","review","accounts","help","search"] as const;
export const agentResultSchema=z.object({actions:z.array(agentActionSchema).max(20),query:z.enum(queryKinds),account:str,category:str,period:str,amount:num,count:num,question:z.string().max(500)}).strict();
export type AgentAction=z.infer<typeof agentActionSchema>;
export type AgentResult=z.infer<typeof agentResultSchema>;
export type AgentContext={accounts:Account[];categories:Category[];transactions:Transaction[];settings:AppSettings};
export type AgentTurn={input:string;reply:string};
export type AgentConfig={provider:"rules"|"ollama"|"lmstudio";model:string};
export type AgentRoute="budget"|"reconcile"|"import"|"accounts"|"transactions";
export type AgentPrefill={accountId?:string;closing?:number;month?:string};
export const emptyResult=(change:Partial<AgentResult>={}):AgentResult=>({actions:[],query:"none",account:"",category:"",period:"",amount:null,count:null,question:"",...change});
const fail=(s:string):never=>{throw new Error(s);};
const norm=(s:string)=>normalize(s).trim();
const named=<T extends {id:string;name:string}>(all:T[],ref:string):T|undefined=>{
 const id=all.find(x=>x.id===ref); if(id)return id;
 const list=all.filter(x=>norm(x.name)===norm(ref));return list.length===1?list[0]:undefined;
};
const label=(s:string,what:string)=>{const v=s.trim();if(!v||v.length>160)fail("Indica "+what+".");return v;};
const amount=(v:number|null,what:string,allowNegative=false,allowZero=false)=>{
 if(v===null||!Number.isFinite(v)||Math.abs(v)>1000000000||Math.abs(v*100-Math.round(v*100))>0.00001||(!allowNegative&&v<0)||(!allowZero&&v===0))fail("Indica "+what+" válido, con hasta dos decimales.");
 return money(v as number);
};
const accountOf=(state:AgentContext,ref:string,active=true)=>{const a=named(state.accounts,ref);if(!a||(active&&!a.active))return fail("Selecciona una cuenta válida: "+(ref||"sin indicar")+".");return a;};
const categoryOf=(state:AgentContext,ref:string,type:TxType)=>{
 const c=named(state.categories.filter(c=>c.type===type),ref);if(!c)return fail("Selecciona una categoría de "+({expense:"gasto",income:"ingreso",transfer:"transferencia"}[type])+".");return c;
};
export function findMovement(rows:Transaction[],reference:string){
 const key=norm(reference);if(!key)return undefined;
 const exact=rows.find(t=>t.id===reference);
 if(exact)return editSource(exact,rows);
 const match=rows.filter(t=>norm(t.description)===key);
 const unique=[...new Map(match.map(r=>{const s=editSource(r,rows);return [s.id,s];})).values()];
 return unique.length===1?unique[0]:undefined;
}
const isEmptyAccount=(a:Account,s:AgentContext)=>!s.transactions.some(t=>t.accountId===a.id||t.transferAccountId===a.id)&&!a.reconciledDate&&a.reconciledBalance==null;
const queryName=(value:string)=>value.trim()||"sin indicar";
export function actionTitle(a:AgentAction){return {create_account:"Crear cuenta",rename_account:"Renombrar cuenta",set_opening_balance:"Fijar saldo inicial",archive_account:"Archivar cuenta",create_category:"Crear categoría",record:"Registrar movimiento",edit_movement:"Editar movimiento",budget:"Configurar presupuesto",plan:"Programar pago"}[a.op];}
export function actionSummary(a:AgentAction){const detail="name" in a?a.name:"account" in a?a.account:"category" in a?a.category:"";return actionTitle(a)+(detail?": "+detail:"")+("amount" in a&&a.amount!==null?" · "+euro.format(a.amount):"");}
/** All writes are evaluated on a clone and only committed after explicit review. */
export function applyAgentActions(input:AgentContext,proposed:AgentAction[],today=localDate(),makeId=()=>crypto.randomUUID(),time=new Date().toISOString()){
 const actions=z.array(agentActionSchema).min(1).max(20).parse(proposed);
 const next:AgentContext=structuredClone(input);
 const summaries:string[]=[];
 for(const a of actions){
  switch(a.op){
   case "create_account":{
    const name=label(a.name,"el nombre de la cuenta");
    if(next.accounts.some(r=>norm(r.name)===norm(name)))fail("Ya existe una cuenta llamada "+name+".");
    const initial=amount(a.amount,"el saldo inicial de "+name,true,true);
    const link=a.destination?accountOf(next,a.destination):undefined;
    if(link&&!(a.kind==="credit"||a.kind==="paypal"))fail("Solo tarjetas de crédito o PayPal admiten cuenta vinculada.");
    if(a.billingDay!==null&&(a.kind!=="credit"||!Number.isInteger(a.billingDay)||a.billingDay<1||a.billingDay>28))fail("El día de liquidación debe estar entre 1 y 28 (solo tarjetas).");
    next.accounts.push({id:makeId(),name,type:a.kind,openingBalance:initial,institution:a.institution.trim(),active:true,createdAt:time,...(link?{linkedAccountId:link.id}:{}),...(a.billingDay!==null?{billingDay:a.billingDay}:{})});
    summaries.push("Cuenta "+name+" · "+accountKindLabels[a.kind]+" · saldo inicial "+euro.format(initial));break;
   }
   case "rename_account":{
    const row=accountOf(next,a.account,false),name=label(a.name,"el nuevo nombre");
    if(next.accounts.some(r=>r.id!==row.id&&norm(r.name)===norm(name)))fail("Ya existe otra cuenta con ese nombre.");
    summaries.push("Cuenta "+row.name+" → "+name);row.name=name;break;
   }
   case "set_opening_balance":{
    const row=accountOf(next,a.account);
    if(!isEmptyAccount(row,next))fail("La cuenta "+row.name+" tiene histórico o una conciliación. Usa Conciliar saldo; no se cambiará el saldo inicial.");
    row.openingBalance=amount(a.amount,"el saldo inicial de "+row.name,true,true);
    summaries.push("Saldo inicial de "+row.name+" · "+euro.format(row.openingBalance));break;
   }
   case "archive_account":{
    const row=accountOf(next,a.account);
    if(balanceAt(row,next.transactions,today)!==0||row.outstandingBalance||next.accounts.some(r=>r.active&&r.linkedAccountId===row.id)||next.settings.household?.planned?.some(p=>p.accountId===row.id))fail("La cuenta tiene saldo, deuda, vínculos o previsiones. Revísala manualmente antes de archivarla.");
    row.active=false;if(next.settings.household?.quickAccountId===row.id)delete next.settings.household.quickAccountId;
    summaries.push("Cuenta archivada sin borrar histórico: "+row.name);break;
   }
   case "create_category":{
    const name=label(a.name,"el nombre de la categoría");
    if(next.categories.some(c=>c.type===a.kind&&norm(c.name)===norm(name)))fail("Ya existe la categoría "+name+".");
    next.categories.push({id:makeId(),name,type:a.kind,keywords:[],essential:a.essential});summaries.push("Categoría "+name);break;
   }
   case "record":
   case "edit_movement":{
    const old=a.op==="edit_movement"?findMovement(next.transactions,a.reference):undefined;
    if(a.op==="edit_movement"&&!old)fail("No hay un movimiento único con esa referencia. Selecciónalo en Movimientos.");
    const kind=a.kind||old?.type;
    if(!kind)return fail("Selecciona gasto, ingreso o transferencia.");
    const name=label(a.name||old?.description||"","el concepto");
    const date=a.date||old?.date||"";
    if(!validDate(date)||date>today)fail("Fecha inválida o futura. Para el futuro utiliza una previsión.");
    const account=accountOf(next,a.account||old?.accountId||"");
    const val=amount(a.amount??(old?Math.abs(old.amount):null),"el importe de "+name);
    const cat=categoryOf(next,a.category||(old?.type===kind?old.categoryId:""),kind);
    const to=kind==="transfer"?accountOf(next,a.destination||old?.transferAccountId||""):undefined;
    if(to&&to.id===account.id)fail("Origen y destino deben ser distintos.");
    const data:Transaction={...old,id:old?.id||makeId(),date,description:name,type:kind,amount:kind==="income"?val:-val,accountId:account.id,categoryId:cat.id,...(a.notes||old?.notes?{notes:a.notes||old?.notes||""}:{}),source:old?.source||"manual",reviewed:true,categoryConfirmed:true,excluded:old?.excluded||false,createdAt:old?.createdAt||time,updatedAt:time,...(to?{transferAccountId:to.id}:{})};
    if(old?.installmentEnabled&&(val!==Math.abs(old.amount)||kind!==old.type||account.id!==old.accountId))fail("Este cargo tiene detalle de cuotas. Corrígelo desde el editor manual.");
    next.transactions=applyTransactionEntry(next.transactions,data,next.accounts,next.categories,makeId,time);
    summaries.push((old?"Editado":"Registrado")+": "+name+" · "+euro.format(data.amount)+" · "+account.name+(to?" → "+to.name:"")+" · "+cat.name);break;
   }
   case "budget":{
    const value=amount(a.amount,"el importe mensual",false,true);
    if(a.kind==="savings"){next.settings.monthlySavingsTarget=value;summaries.push("Objetivo de ahorro mensual: "+euro.format(value));break;}
    const household=next.settings.household??(next.settings.household={});
    if(a.kind==="income"){household.income=value;summaries.push("Ingresos mensuales previstos: "+euro.format(value));}
    else {const cat=categoryOf(next,a.category,"expense");household.categories={...household.categories,[cat.id]:value};summaries.push("Presupuesto mensual de "+cat.name+": "+euro.format(value));}
    // A single instruction is not an assertion that the whole budget is complete.
    break;
   }
   case "plan":{
    const name=label(a.name,"el concepto"),account=accountOf(next,a.account),cat=categoryOf(next,a.category,"expense"),total=amount(a.amount,a.recurring?"el importe por periodo":"el coste total");
    if(!validDate(a.date)||a.date<today)fail("Indica la fecha del primer pago pendiente.");
    const interval=a.interval??1,count=a.recurring?1:a.count;
    if(!Number.isInteger(interval)||interval<1||interval>12||count===null||!Number.isInteger(count)||count<1||count>120)fail("Indica número y periodicidad de los pagos.");
    const cents=Math.round(total*100),n=count as number,part=Math.floor(cents/n);
    if(part<1)fail("El importe no cubre un céntimo por cuota.");
    const plan:PlannedPayment={id:makeId(),description:name,amount:part/100,finalAmount:(cents-part*(n-1))/100,firstDate:a.date,categoryId:cat.id,accountId:account.id,intervalMonths:interval,count:a.recurring?null:n};
    const h=next.settings.household??(next.settings.household={});
    if((h.planned||[]).some(p=>norm(p.description)===norm(name)&&p.accountId===account.id&&p.firstDate===a.date))fail("Ya existe una previsión parecida; comprueba el calendario.");
    h.planned=[...(h.planned||[]),plan];summaries.push("Previsión "+name+" · "+euro.format(plan.amount)+(a.recurring?" por periodo":" × "+n+" (última "+euro.format(plan.finalAmount!)+")")+" · "+a.date);break;
   }
  }
 }
 const journal=createTransactionRecord(input.transactions,next.transactions,"Asistente · "+actions.length+" instrucciones",makeId(),time);
 if(journal)next.settings.transactionHistory=[journal,...(next.settings.transactionHistory||[])].slice(0,20);
 return {next,summaries};
}
/** Stale account/transaction/budget proposals may not overwrite newer changes. */
export function agentSnapshot(s:AgentContext){
 const {assistant:_assistant,...settings}=s.settings;
 const sorted=<T extends {id:string}>(a:T[])=>[...a].sort((a,b)=>a.id.localeCompare(b.id));
 return JSON.stringify([sorted(s.accounts),sorted(s.categories),sorted(s.transactions),settings]);
}
export function resolveAgentActions(actions:AgentAction[],state:AgentContext,today=localDate(),input=""):AgentAction[]{
 const nextNames=actions.filter(a=>a.op==="create_account").map(a=>a.name);
 const resolveAccount=(ref:string)=>named(state.accounts.filter(a=>a.active),ref)?.id||nextNames.find(n=>norm(n)===norm(ref))||ref;
 const resolveCategory=(ref:string,kind:TxType)=>named(state.categories.filter(c=>c.type===kind),ref)?.id||ref;
 return actions.map(a=>{
  if(a.op==="record"||a.op==="edit_movement"){
   const old=a.op==="edit_movement"?findMovement(state.transactions,a.reference):undefined;
   const kind=a.kind||old?.type||"";
   const name=a.name||old?.description||"";
   let account=resolveAccount(a.account||old?.accountId||"");
   if(!account&&a.op==="record"&&state.settings.household?.quickAccountId&&!/\b(?:visa|mastercard|tarjeta|paypal|efectivo|cuenta)\b/.test(norm(input)))account=resolveAccount(state.settings.household.quickAccountId);
   const recognized=kind?resolveCategory(a.category,kind):a.category;
   const explicitlyNamed=kind&&state.categories.some(c=>c.type===kind&&(c.id===a.category||norm(c.name)===norm(a.category))&&norm(input).includes(norm(c.name)));
   const learned=kind&&name&&!explicitlyNamed&&a.op==="record"?learnedCategory(name,kind,state.categories,state.transactions):undefined;
   let category=learned?.id||recognized||(old?.type===kind?old?.categoryId:"")||"";
   if(!category&&kind&&name){const inferred=parseEntry((kind==="income"?"Ingreso ":kind==="transfer"?"Traspaso ":"Gasto ")+name,state.accounts,state.categories,state.transactions,today);if(inferred.type===kind)category=inferred.categoryId;}
   return {...a,name,kind,account,destination:resolveAccount(a.destination||old?.transferAccountId||""),category,date:a.date||old?.date||"",amount:a.amount??(old?Math.abs(old.amount):null),notes:a.notes||old?.notes||"",...(a.op==="edit_movement"&&old?{reference:old.id}:{})};
  }
  if(a.op==="plan")return {...a,account:resolveAccount(a.account),category:resolveCategory(a.category,"expense")};
  if(a.op==="budget")return {...a,category:resolveCategory(a.category,"expense")};
  if(a.op==="create_account")return {...a,destination:resolveAccount(a.destination)};
  if("account" in a)return {...a,account:resolveAccount(a.account)};
  return a;
 });
}
/** Recognizes creation of accounts, not registration of a transaction IN an account. */
export function isAccountCreationIntent(input:string){
 const n=norm(input);
 if(input.includes("?")||/^(?:como|que|cuantas|puedo)\b/.test(n))return false;
 const matches=[...n.matchAll(/\b(?:crea(?:r|me|mos)?|configure|configura(?:r)?|anade|anadir|alta|abrir|registre|registrar)\s+((?:[\w]+\s+){0,5}?)(?:cuentas?|tarjetas?|fondos?)\b/g)];
 return matches.some(m=>! /\b(?:gastos?|ingresos?|movimientos?|pagos?|transferencias?|compras?|categorias?|cuotas?)\b/.test(m[1]||""));
}
const knownAccountNames: [RegExp,string][]=[
 [/^gastos familiares\b/i,"Gastos familiares"],[/^gastos\b/i,"Gastos"],[/^n[oó]mina\b/i,"Nómina"],[/^laboral\b/i,"Laboral"],
 [/^fondo de inversi[oó]n\b/i,"Fondo de inversión"],[/^fondo de ahorro\b/i,"Fondo de ahorro"],[/^ahorro\b/i,"Ahorro"],
 [/^efectivo\b/i,"Efectivo"],[/^paypal\b/i,"PayPal"],[/^visa\b/i,"VISA"]
];
function accountFromSegment(segment:string):{name:string;context:string}|null{
 let text=segment.trim().replace(/^[,;\s]+|[,;\s]+$/g,"").replace(/^(?:y\s+|una?\s+|la\s+|el\s+)/i,"").trim();
 const quoted=text.match(/^["“«]([^"”»\n]{1,80})["”»]/);
 if(quoted)return {name:quoted[1]!.trim(),context:text};
 // Descriptions are not part of the name. Preserve custom labels when explicitly delimited.
 const boundary=text.search(/\s+(?:para|como|con saldo|destinad[ao]\s+a|de momento|por ahora|todas?\s+con)\b|\s*[,;:]\s*|\s+[–—-]\s+|\.\s+/i);
 if(boundary>=0)text=text.slice(0,boundary).trim();
 text=text.replace(/[.]+$/,"").trim();
 if(!text)return null;
 for(const [pattern,label] of knownAccountNames){
  const match=text.match(pattern);
  if(match){
   const rest=text.slice(match[0].length).trim();
   // Only shorten well-known labels when what follows clearly describes their use.
   if(!rest||/^(?:mis|gastos?|ingresos?|donde|cobro|sueldo|ahorr|familiar|profesional|personal)\b/i.test(rest))
    return {name:label,context:segment};
  }
 }
 if(text.length>80||/\b(?:saldo|euros?|vamos|luego|primero|quiero|cuenta llamada)\b/i.test(text)||/\d+\s*[:.)]/.test(text))return null;
 return {name:text,context:segment};
}
function openingBalance(segment:string):number|null{
 if(/\bsaldo(?:\s+inicial)?\s+(?:(?:de|a)\s+)?(?:cero|0)\b/i.test(segment))return 0;
 const match=segment.match(/(?:saldo(?: inicial)?(?: de)?|con)\s*([+-]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?)\s*(?:€|euros?\b)/i);
 if(!match)return null;
 const raw=match[1]!.replace(/\s/g,"");
 const value=Number(raw.includes(",")?raw.replace(/\./g,"").replace(",","."):/^[+-]?\d{1,3}(?:\.\d{3})+$/.test(raw)?raw.replace(/\./g,""):raw);
 return Number.isFinite(value)?value:null;
}
function localAccountCreation(input:string,state:AgentContext):AgentResult|null {
 if(!isAccountCreationIntent(input))return null;
 const n=norm(input);
 const namedList=[...input.matchAll(/["“«]([^"”»\n]{1,80})["”»]/g)];
 let segments:{name:string;context:string}[]=[];
 // Number markers are not amounts. Require at least two consecutive markers.
 const numbered=[...input.matchAll(/(?:^|[\s,;])([1-9]\d?)\s*(?::\s*|[.)-]\s+)/g)];
 if(numbered.length>=2&&numbered.every((m,i)=>Number(m[1])===i+1)){
  const parsed=numbered.map((m,i)=>accountFromSegment(input.slice((m.index||0)+m[0].length,numbered[i+1]?.index??input.length)));
  if(parsed.every((a):a is NonNullable<typeof a>=>!!a))segments=parsed;
 } else if(namedList.length){
  segments=namedList.map((m,i)=>({name:m[1]!.trim(),context:input.slice((m.index||0)+m[0].length,namedList[i+1]?.index??input.length)}));
  if(/\bfondo (?:de )?inversion\b/.test(n)&&!segments.some(m=>/fondo|inversion/.test(norm(m.name))))segments.push({name:"Fondo de inversión",context:"ahorro"});
 } else {
  const list=input.match(/\b(?:cuentas|tarjetas|fondos)\s*(?:llamadas?\s*)?:\s*([\s\S]+)/i);
  if(list){
   const tail=list[1]!.replace(/(?:[.;]\s*|,\s*)?(?:de momento|por ahora|todas?\s+con|todos?\s+con)\b[\s\S]*$/i,"").trim();
   const pieces=tail.includes(";")?tail.split(";"):/\b(?:para|como)\b/i.test(tail)?[]:tail.split(/,|\s+y\s+/i);
   const parsed=pieces.filter(p=>p.trim()).map(accountFromSegment);
   if(parsed.length&&parsed.every((a):a is NonNullable<typeof a>=>!!a))segments=parsed;
  } else {
   const one=input.match(/(?:crea(?:r)?|añade|anade|configura)\s+(?:una?\s+)?(?:cuenta|tarjeta)\s+(?:llamada\s+)?(.+)$/i);
   if(one){const parsed=accountFromSegment(one[1]!);if(parsed)segments=[{...parsed,context:input}];}
  }
 }
 // Do not guess missing labels, silently drop a numbered item, or inflate the user's list.
 if(!segments.length||segments.length>20)return emptyResult({question:"Dime los nombres de las cuentas, separados por comas o numerados. No he registrado ningún gasto ni ingreso."});
 const requestedCount=n.match(/\b(?:crea|crear|anade|anadir|configura)\s+(dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|[2-9]|1[0-9]|20)\s+(?:cuentas|tarjetas)\b/);
 const counts:Record<string,number>={dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9,diez:10};
 if(requestedCount&&segments.length!==(counts[requestedCount[1]!]||Number(requestedCount[1])))return emptyResult({question:"No he identificado todos los nombres de las cuentas. Enuméralos y volveré a preparar la propuesta."});
 const globalZero=/\b(?:todas?|todos?)\b.{0,70}\b(?:cero|0)\b/i.test(input);
 const actions:AgentAction[]=segments.map(({name,context})=>{
  const label=norm(name);
  const kind=label.includes("paypal")?"paypal":/\b(?:visa|credito|tarjeta)\b/.test(label)||(/\b(?:tarjeta)\b/.test(n)&&segments.length===1)?"credit":/\befectivo\b/.test(label)?"cash":
    /\b(?:fondo|ahorro|inversion)\b/.test(label)||(!/\b(?:gastos|nomina|laboral)\b/.test(label)&&/\b(?:ahorro|ahorrar)\b/.test(norm(context)))?"savings":"checking";
  return {op:"create_account",name:name.trim(),kind,amount:openingBalance(context)??(globalZero?0:null),institution:"",destination:"",billingDay:null};
 });
 const seen=new Set(state.accounts.map(a=>norm(a.name)));
 const unique=actions.filter(a=>{if(a.op!=="create_account")return false;const key=norm(a.name);if(seen.has(key))return false;seen.add(key);return true;});
 return emptyResult({actions:unique,question:unique.length?"He preparado las cuentas, no movimientos. Introduce el saldo anterior al primer apunte o usa «Poner saldos pendientes a 0 €» si quieres empezar y fijarlos después. No he archivado ninguna cuenta.":"Esas cuentas ya existen. Consulta Cuentas y deudas para revisarlas."});
}
/** Account creation, and deterministic corrections to a pending account batch,
 * must never be downgraded to a transaction classification by a model. */
export function preferLocalAccountResult(input:string,fallback:AgentResult,pending:AgentAction[]){
 if(isAccountCreationIntent(input)&&fallback.actions.length>0&&fallback.actions.every(a=>a.op==="create_account"))return true;
 if(isAccountCreationIntent(input)&&fallback.question.startsWith("Esas cuentas ya existen"))return true;
 return pending.length>0&&pending.every(a=>a.op==="create_account")&&fallback.actions.length>0&&fallback.actions.every(a=>a.op==="create_account");
}
export function guardAccountResult(input:string,fallback:AgentResult,result:AgentResult,pending:AgentAction[]):AgentResult{
 if(preferLocalAccountResult(input,fallback,pending))return fallback;
 if(isAccountCreationIntent(input)){
  if(result.actions.length&&result.actions.every(a=>a.op==="create_account"))return result;
  return fallback;
 }
 if(pending.length&&pending.every(a=>a.op==="create_account")&&result.actions.some(a=>a.op==="record"||a.op==="edit_movement"))
  return emptyResult({question:"Tienes cuentas sin confirmar. Termina o cancela esa propuesta antes de registrar movimientos."});
 return result;
}
export function localAgent(input:string,state:AgentContext,pending:AgentAction[]=[],today=localDate()):AgentResult{
 const n=norm(input);
 if(pending.length&&/^(?:todas?|todos?|pon(?:les)?|deja(?:las|los)?).*\b(?:cero|0)\b/.test(n)&&pending.every(a=>a.op==="create_account"))return emptyResult({actions:pending.map(a=>a.op==="create_account"?{...a,amount:0}:a),question:"He puesto saldo inicial 0 en las propuestas. Confirma solo si corresponde al inicio del periodo que vas a contabilizar."});
 const accounts=localAccountCreation(input,state);if(accounts)return accounts;
 // Simple, unambiguous budget instructions also work without a language model.
 if(/\b(?:presupuest|presupuesta|presupuesto|establece|fija|configura|ajusta|objetivo|reserva)\w*/.test(n)&&!/\b(?:cuanto|puedo|como|que|cual)\b/.test(n)&&!input.includes("?")){
  const values=[...input.matchAll(/([+-]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?)\s*(?:€|euros?\b)/gi)];
  if(values.length===1){const raw=values[0]![1]!.replace(/\s/g,"");const val=Number(raw.includes(",")?raw.replace(/\./g,"").replace(",","."):/^\d{1,3}(?:\.\d{3})+$/.test(raw)?raw.replace(/\./g,""):raw);
   const savings=/\b(?:ahorro|ahorrar)\b/.test(n),income=/\b(?:ingresos|nomina)\b/.test(n),cats=state.categories.filter(c=>c.type==="expense"&&(" "+n+" ").includes(" "+norm(c.name)+" "));
   if(Number.isFinite(val)&&val>=0&&(savings||income||cats.length===1))return emptyResult({actions:[{op:"budget",kind:savings?"savings":income?"income":"category",category:cats.length===1?cats[0]!.id:"",amount:val}],question:"Presupuesto mensual propuesto. Comprueba el importe."});
  }
 }
 // A real balance is not a request to create a movement.
 if(/\b(?:saldo real|saldo actual|saldo del banco|saldo que hay)\b/.test(n)){
  const matches=state.accounts.filter(a=>a.active&&(" "+n+" ").includes(" "+norm(a.name)+" "));
  const values=[...input.matchAll(/([+-]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?)\s*(?:€|euros?\b)/gi)];
  let value:number|null=null;
  if(values.length===1){const raw=values[0]![1]!.replace(/\s/g,"");const p=Number(raw.includes(",")?raw.replace(/\./g,"").replace(",","."):/^[+-]?\d{1,3}(?:\.\d{3})+$/.test(raw)?raw.replace(/\./g,""):raw);if(Number.isFinite(p))value=p;}
  return emptyResult({query:"reconcile",account:matches.length===1?matches[0]!.id:"",amount:value});
 }

 // Never treat setup commands or questions as real income or expenses.
 if(/\b(?:crea|crear|renombra|renombrar|archiva|archivar|cierra|elimina|borra|cambia|recategoriza|corrige|presupuesta|establece|configura|ajusta)\b/.test(n))return emptyResult({question:"Para interpretar esta instrucción de configuración o corrección, activa la IA local; también puedes editar los datos en su sección. No se ha registrado ningún gasto."});
 const question=input.includes("?")||/^(?:cuanto|cuantos|como|que|cuando|cual|cuales|puedo|dime|muestra|revisa|analiza|busca|comprueba|ver|consulta)\b/.test(n);
 if(question){
  if(/\b(?:descuadre|desfase|cuadra|concili|diferencia)\w*/.test(n))return emptyResult({query:"reconcile"});
  if(/\b(?:importar|extracto|pdf|csv)\b/.test(n))return emptyResult({query:"import"});
  if(/\b(?:cuotas|plazos|fraccionad)\w*/.test(n)&&/\b(?:comprar|compra|permitirme|pagar|simular|puedo)\b/.test(n)){const d=parseEntry(input,state.accounts,state.categories,state.transactions,today);return emptyResult({query:"simulate",amount:d.amount,count:d.installmentCount});}
  if(/\b(?:saldo|saldos|cuentas)\b/.test(n))return emptyResult({query:"balances"});
  if(/\b(?:recurrentes|suscripciones|recibos|habitual)\b/.test(n))return emptyResult({query:"recurring"});
  if(/\b(?:proximos|pendientes|cuotas|pagos)\b/.test(n))return emptyResult({query:"upcoming"});
  if(/\b(?:ahorro|ahorrar|reducir)\b/.test(n))return emptyResult({query:"savings"});
  if(/\b(?:puedo gastar|disponible|cuanto puedo|cuanto dinero|margen)\b/.test(n))return emptyResult({query:"spending"});
  if(/\b(?:anual|ano|12 meses)\b/.test(n))return emptyResult({query:"annual"});
  if(/\b(?:gastos|gastado|presupuesto|ingresos)\b/.test(n))return emptyResult({query:"month"});
  return emptyResult({query:"help"});
 }
 const multiple=parseBatch(input,state.accounts,state.categories,state.transactions,today);
 const entries=multiple.length?multiple:[{raw:input,draft:parseEntry(input,state.accounts,state.categories,state.transactions,today)}];
 if(entries.every(e=>!e.draft.type||e.draft.amount===null))return emptyResult({question:"Indica el importe, concepto y cuenta, o conecta el modelo local para una instrucción más libre."});
 const actions:AgentAction[]=entries.map(({raw,draft})=>{
  const d=applyHabitualAccount(draft,raw,state.accounts,state.settings.household?.quickAccountId||"");
  if(d.plan)return {op:"plan",name:d.description,amount:d.amount,date:d.date,account:d.accountId,category:d.categoryId,count:d.installmentCount,interval:1,recurring:false};
  return {op:"record",name:d.description,kind:d.type,amount:d.amount,date:d.date,account:d.accountId,destination:d.transferAccountId,category:d.categoryId,notes:""};
 });
 return emptyResult({actions,question:"Comprueba las propuestas antes de guardar."});
}
/** Only narrow, relevant context is sent to the opted-in loopback model. */
export function makeAgentContext(state:AgentContext,input:string,history:AgentTurn[],pending:AgentAction[],month:string){
 const n=norm(input),words=n.split(/\s+/).filter(w=>w.length>=4);
 const recent=state.transactions.filter(t=>!t.transferPairId||t.amount<0).slice().sort((a,b)=>b.date.localeCompare(a.date));
 const matching=recent.filter(t=>words.some(w=>norm(t.description).includes(w)||norm(state.accounts.find(a=>a.id===t.accountId)?.name||"").includes(w)));
 const rows=[...new Map([...matching.slice(0,20),...recent.slice(0,15)].map(t=>[t.id,t])).values()].slice(0,25);
 return {today:localDate(),month,accounts:state.accounts.filter(a=>a.active).slice(0,80).map(({id,name,type})=>({id,name,type})),categories:state.categories.slice(0,150).map(({id,name,type})=>({id,name,type})),recent:rows.map(({id,date,description,amount,accountId,categoryId,type})=>({id,date,description:description.slice(0,100),amount,accountId,categoryId,type})),history:history.slice(-4).map(t=>({input:t.input.slice(0,500),reply:t.reply.slice(0,500)})),pending};
}
export function answerAgentQuery(result:AgentResult,state:AgentContext,selectedMonth:string,today=localDate()):{text:string;route?:AgentRoute;prefill?:AgentPrefill}{
 const {accounts,categories,transactions,settings}=state,month=/^\d{4}-(0[1-9]|1[0-2])$/.test(result.period)?result.period:selectedMonth;
 const report=projectBudget(transactions,categories,settings,month),current=spendingOverview(accounts,transactions,categories,settings,today);
 const fmt=(n:number)=>euro.format(n);
 switch(result.query){
  case "balances":{const a=result.account?named(accounts.filter(a=>a.active),result.account):undefined;if(result.account&&!a)return {text:"No encuentro esa cuenta. Indica el nombre exacto."};const list=a?[a]:accounts.filter(a=>a.active);return {text:list.length?list.map(a=>a.name+": "+fmt(balanceAt(a,transactions,today))).join("\n")+"\nSaldos contabilizados; contrástalos con el saldo real.": "Todavía no hay cuentas activas.",route:"accounts"};}
  case "spending":return {text:current.available===null?"Necesito el presupuesto revisado o varios meses de movimientos.": "Margen prudente hasta fin de mes: "+fmt(current.available)+" ("+fmt(current.daily!)+" al día). Reserva "+fmt(current.remaining)+" de gastos, "+fmt(current.reserve)+" de ahorro y "+fmt(current.cardReserve)+" de tarjetas; no incluye ingresos futuros.",route:"budget"};
  case "month":{let rows=transactions.filter(t=>t.date.startsWith(month)&&!t.excluded);const cat=result.category?named(categories,result.category):undefined;const account=result.account?named(accounts,result.account):undefined;if(result.category&&!cat||result.account&&!account)return {text:"No encuentro esa categoría o cuenta."};if(cat)rows=rows.filter(t=>t.categoryId===cat.id);if(account)rows=rows.filter(t=>t.accountId===account.id);const expense=rows.filter(t=>t.type==="expense").reduce((n,t)=>n-t.amount,0),income=rows.filter(t=>t.type==="income").reduce((n,t)=>n+t.amount,0);return {text:month+(cat?" · "+cat.name:"")+(account?" · "+account.name:"")+"\nIngresos registrados: "+fmt(income)+"\nGastos registrados: "+fmt(expense)+"\nBalance del periodo: "+fmt(income-expense)+(cat||account?"":report.meaningful?"\nPrevisión de gasto: "+fmt(report.forecast[0]!.expense)+".":"\nCompleta el presupuesto para conocer la previsión."),route:"budget"};}
  case "annual":return {text:report.meaningful?"Previsión de 12 meses desde "+month+":\n"+report.forecast.map(m=>m.month+": ingresos "+fmt(m.income)+" · gastos "+fmt(m.expense)+" · margen "+fmt(m.income-m.expense)).join("\n"):"No hay una base de presupuesto suficiente para una previsión anual.",route:"budget"};
  case "savings":{const top=report.monthly.filter(c=>!c.essential&&c.actual>0).sort((a,b)=>b.actual-a.actual).slice(0,4);return {text:(top.length?"Gastos no esenciales de "+month+":\n"+top.map(c=>c.name+": "+fmt(c.actual)).join("\n")+"\n":"Todavía no hay gastos no esenciales registrados.\n")+report.recommendations.join("\n")+"\nObjetivo mensual: "+fmt(settings.monthlySavingsTarget)+". Revisa los compromisos antes de recortar gastos básicos.",route:"budget"};}
  case "recurring":{const recurring=detectRecurring(transactions,today);return {text:recurring.length?"Gastos recurrentes detectados (estimaciones):\n"+recurring.slice(0,12).map(r=>r.description+" · "+fmt(r.amount)+" · "+r.lastDate).join("\n")+(report.recurringAlerts.length?"\nVariaciones: "+report.recurringAlerts.map(r=>r.description+" "+fmt(r.difference)).join(" · "):""):"Necesito más movimientos de meses anteriores para detectar recurrencias.",route:"budget"};}
  case "upcoming":{const pending=current.report.forecast.flatMap(m=>m.payments).filter(p=>p.remaining>0&&p.date>=today);return {text:pending.length?"Próximos compromisos:\n"+pending.slice(0,12).map(p=>p.date+" · "+p.description+" · "+fmt(p.remaining)).join("\n"):"No hay pagos pendientes identificados. Añade los compromisos futuros.",route:"budget"};}
  case "simulate":{const sim=result.amount&&result.count?simulatePurchase(current.report,result.amount,result.count,today.slice(0,7),settings.monthlySavingsTarget):null;return {text:sim?"Cuota estimada: "+fmt(sim.quota)+"; última "+fmt(sim.last)+". "+(current.report.meaningful?sim.negative+" meses de los próximos 12 con margen negativo tras la reserva de ahorro.":"Completa el presupuesto para estimar la capacidad de pago.")+" Simulación: no he registrado la compra.":"Indica el importe total y el número de cuotas.",route:"budget"};}
  case "reconcile":{const a=named(accounts.filter(a=>a.active),result.account),value=result.amount;const prefill:AgentPrefill={...(a?{accountId:a.id}:{}),...(a&&value!==null&&Number.isFinite(value)?{closing:money(value)}:{}),month};return {text:(a?"Cuenta: "+a.name+(prefill.closing!==undefined?" · saldo real indicado: "+fmt(prefill.closing):"")+". ":"")+"Abre Conciliar saldo, verifica cuenta, fechas y saldo real y adjunta el extracto. Compararé movimientos y prepararé correcciones sin modificar nada hasta tu confirmación.",route:"reconcile",prefill};}
  case "import":{const a=named(accounts.filter(a=>a.active),result.account);return {text:"Abre Importar para "+(a?"la cuenta "+a.name:"seleccionar la cuenta")+" y el PDF o CSV. La extracción, detección de duplicados y revisión se hacen en este dispositivo.",route:"import",...(a?{prefill:{accountId:a.id}}:{})};}
  case "review":return {text:"Abre Movimientos para revisar y editar los apuntes. Puedes confirmar categorías en bloque.",route:"transactions"};
  case "accounts":return {text:"Puedes crear, editar o consultar cuentas y tarjetas en Cuentas y deudas.",route:"accounts"};
  case "search":{const key=norm(result.category||result.account);const hits=transactions.filter(t=>!key||norm(t.description).includes(key)||norm(accounts.find(a=>a.id===t.accountId)?.name||"")===key||norm(categories.find(c=>c.id===t.categoryId)?.name||"")===key).slice(0,10);return {text:hits.length?hits.map(t=>t.date+" · "+t.description+" · "+fmt(t.amount)).join("\n"):"No encuentro movimientos con esa referencia.",route:"transactions"};}
  case "help":return {text:"Pídeme que cree cuentas, registre movimientos, prepare cuotas o presupuestos y consulte saldos. Puedes adjuntar tickets, importar extractos y revisar descuadres desde sus herramientas."};
  default:return {text:result.question||"Necesito más información. No se ha guardado ningún cambio."};
 }
}
