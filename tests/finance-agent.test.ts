import {describe,expect,test} from "bun:test";
import {defaultAccounts,defaultCategories,defaultSettings} from "../src/lib/defaults";
import {agentResultSchema,agentSnapshot,answerAgentQuery,applyAgentActions,emptyResult,localAgent,guardAccountResult,preferLocalAccountResult,makeAgentContext,resolveAgentActions,type AgentAction,type AgentContext} from "../src/lib/finance-agent";
import {balanceAt} from "../src/lib/household";
import {reverseTransactionRecord} from "../src/lib/transaction-history";
const today="2026-12-24";
const fresh=():AgentContext=>({accounts:structuredClone(defaultAccounts),categories:structuredClone(defaultCategories),transactions:[],settings:structuredClone(defaultSettings)});
const account=(name:string,amount:number|null=0,kind:"checking"|"savings"|"credit"="checking"):AgentAction=>({op:"create_account",name,kind,amount,institution:"",destination:"",billingDay:null});
const record=(over:Partial<Extract<AgentAction,{op:"record"}>>={}):Extract<AgentAction,{op:"record"}>=>({op:"record",name:"Eroski",kind:"expense",amount:25.5,date:today,account:"Gastos",destination:"",category:"exp-food",notes:"",...over});
const commit=(s:AgentContext,a:AgentAction[])=>applyAgentActions(s,a,today).next;
const newState=()=>commit(fresh(),[account("Gastos",1000),account("Nómina",2000),account("Fondo",0,"savings")]);

describe("asistente ejecutor de instrucciones",()=>{
 test("reproduce la instrucción de configuración del usuario sin IA, sin confundir gastos con una consulta",()=>{
  const text='para comenzar vamos a crear las cuentas que utilizo. "Gastos" para gastos familiares. "nomina" para mis gastos y donde cobro. "Laboral" para gastos varios (estoy pensando en quitarla. y por ultimo un fondo de inversion para ahorrar';
  const s=fresh(),r=localAgent(text,s,[],today);
  expect(r.actions.map(a=>a.op)).toEqual(["create_account","create_account","create_account","create_account"]);
  expect(r.actions.map(a=>"name" in a?a.name:"")).toEqual(["Gastos","nomina","Laboral","Fondo de inversión"]);
  expect(r.actions.map(a=>"kind" in a?a.kind:null)).toEqual(["checking","checking","checking","savings"]);
  expect(()=>commit(s,r.actions)).toThrow("saldo inicial");
  const zero=localAgent("pon todos los saldos a cero",s,r.actions,today);
  const next=commit(s,zero.actions);
  expect(next.accounts).toHaveLength(5);expect(s.accounts).toHaveLength(1);
  expect(next.transactions).toHaveLength(0);
 });
 test("instrucción numerada de la captura: solo crea cuentas",()=>{
  const text="quiero crear varias cuentas y luego vamos poniendo los saldos y gastos. 1: gastos gastos familiares , 2: nomina mis gastos";
  const s=fresh(),r=localAgent(text,s,[],today);
  expect(r.actions).toEqual([account("Gastos",null),account("Nómina",null)]);
  expect(preferLocalAccountResult(text,r,[])).toBe(true);
  const next=commit(s,localAgent("pon todos los saldos a cero",s,r.actions,today).actions);
  expect(next.transactions).toEqual([]);expect(next.accounts.map(a=>a.name)).toContain("Nómina");
 });
 test("instrucción de cuatro cuentas con descripciones y saldos a cero",()=>{
  const text="Crea cuatro cuentas: Gastos, para gastos familiares; Nómina, para cobrar mi sueldo y mis gastos personales; Laboral, para gastos profesionales; y Fondo de inversión, como cuenta de ahorro. De momento, todas con saldo inicial de cero euros.";
  const s=fresh(),r=localAgent(text,s,[],today);
  expect(r.actions).toEqual([account("Gastos",0),account("Nómina",0),account("Laboral",0),account("Fondo de inversión",0,"savings")]);
  expect(commit(s,r.actions).transactions).toHaveLength(0);
 });
 test("lista sencilla sin comillas y nombres propios explícitos",()=>{
  const s=fresh(),r=localAgent("Crea tres cuentas: Gastos, Nómina y Laboral",s,[],today);
  expect(r.actions).toEqual([account("Gastos",null),account("Nómina",null),account("Laboral",null)]);
  const one=localAgent("Crea una cuenta llamada Viajes con saldo inicial de 1.500,50 euros",s,[],today);
  expect(one.actions).toEqual([account("Viajes",1500.50)]);
 });
 test("una equivocación del modelo no transforma una orden de alta en ingreso",()=>{
  const s=fresh(),input="Quiero crear varias cuentas pero todavía no sé cuáles";
  const fallback=localAgent(input,s,[],today);
  const misclassified=emptyResult({actions:[record({kind:"income",name:input})]});
  expect(guardAccountResult(input,fallback,misclassified,[]).actions).toEqual([]);
  const ordinary="He gastado 25 euros en Eroski";
  expect(guardAccountResult(ordinary,emptyResult(),emptyResult({actions:[record()]}),[]).actions).toHaveLength(1);
 });
 test("no permite convertir una aclaración de saldos en un movimiento",()=>{
  const s=fresh(),pending=[account("Gastos",null)],input="pon todos los saldos a cero";
  const fallback=localAgent(input,s,pending,today);
  expect(guardAccountResult(input,fallback,emptyResult({actions:[record()]}),pending).actions).toEqual([account("Gastos",0)]);
 });
 test("crea cuentas y registra en ellas en el mismo lote; el original no se modifica",()=>{
  const s=fresh();
  const next=commit(s,[account("Gastos",100),record()]);
  const a=next.accounts.find(a=>a.name==="Gastos")!;
  expect(balanceAt(a,next.transactions,today)).toBe(74.5);
  expect(next.transactions[0]!.categoryId).toBe("exp-food");
  expect(s.accounts).toHaveLength(1);expect(s.transactions).toHaveLength(0);
 });
 test("una instrucción inválida impide todo el lote",()=>{
  const s=fresh(),before=JSON.stringify(s);
  expect(()=>commit(s,[account("Gastos"),record({amount:null})])).toThrow();
  expect(JSON.stringify(s)).toBe(before);
 });
 test("rechaza cuentas duplicadas, importes infinitos, precisión excesiva y cuenta desconocida",()=>{
  const s=newState();
  expect(()=>commit(s,[account("gástos")])).toThrow("Ya existe");
  expect(()=>commit(s,[record({amount:1.123})])).toThrow();
  expect(()=>commit(s,[record({amount:Infinity})])).toThrow();
  expect(()=>commit(s,[record({account:"No existe"})])).toThrow();
  expect(()=>commit(s,[record({category:"inc-salary"})])).toThrow();
 });
 test("una transferencia crea dos apuntes opuestos y no es gasto ni ingreso",()=>{
  const s=newState();
  const tr=record({name:"Ahorro",kind:"transfer",amount:250,account:"Nómina",destination:"Fondo",category:s.categories.find(c=>c.type==="transfer")!.id});
  const next=commit(s,[tr]);expect(next.transactions).toHaveLength(2);expect(next.transactions.reduce((a,t)=>a+t.amount,0)).toBe(0);
  expect(next.transactions.every(t=>t.type==="transfer")).toBe(true);
  expect(balanceAt(next.accounts.find(a=>a.name==="Fondo")!,next.transactions,today)).toBe(250);
  expect(reverseTransactionRecord(next.transactions,next.settings.transactionHistory![0]!,next.accounts,next.categories)).toEqual([]);
 });
 test("editar movimiento es inequívoco, conserva origen y es reversible",()=>{
  const s=commit(newState(),[record()]);
  const t=s.transactions[0]!;
  const edits:AgentAction[]=[{op:"edit_movement",reference:t.id,name:"",kind:"",amount:30,date:"",account:"",destination:"",category:"",notes:""}];
  const next=commit(s,resolveAgentActions(edits,s,today));
  expect(next.transactions[0]!.amount).toBe(-30);
  expect(next.transactions[0]!.id).toBe(t.id);
  expect(reverseTransactionRecord(next.transactions,next.settings.transactionHistory![0]!,next.accounts,next.categories)).toEqual(s.transactions);
  expect(()=>commit(s,[{...edits[0]!,reference:"no existe"} as AgentAction])).toThrow();
 });
 test("no permite fijar saldo inicial de cuenta con histórico ni archivarla con saldo o compromisos",()=>{
  const s=commit(newState(),[record()]);
  expect(()=>commit(s,[{op:"set_opening_balance",account:"Gastos",amount:900}])).toThrow("Conciliar saldo");
  expect(()=>commit(s,[{op:"archive_account",account:"Gastos"}])).toThrow();
  const zero=commit(s,[account("Vacía")]);
  expect(commit(zero,[{op:"archive_account",account:"Vacía"}]).accounts.find(a=>a.name==="Vacía")!.active).toBe(false);
  expect(localAgent("el saldo real de Gastos es 400 euros",s,[],today).query).toBe("reconcile");
 });
 test("presupuesto editable y previsión exacta en céntimos no alteran saldo",()=>{
  const s=newState();
  const r=localAgent("Presupuesta 350 € al mes para alimentación",s,[],today);
  expect(r.actions[0]).toMatchObject({op:"budget",kind:"category",amount:350});
  const next=commit(s,[...r.actions,{op:"budget",kind:"savings",category:"",amount:100},{op:"plan",name:"Lavadora",amount:600.01,date:today,account:"Gastos",category:"exp-food",count:6,interval:1,recurring:false}]);
  expect(next.settings.household?.categories?.["exp-food"]).toBe(350);
  expect(next.settings.monthlySavingsTarget).toBe(100);
  const p=next.settings.household!.planned![0]!;
  expect(p.amount).toBe(100);expect(p.finalAmount).toBe(100.01);expect(next.transactions).toEqual([]);
 });
 test("una pregunta no crea movimientos ni finge datos",()=>{
  const s=newState();
  expect(localAgent("¿Cómo crear cuentas?",s,[],today).actions).toEqual([]);
  expect(localAgent("¿Puedo comprar una lavadora de 300 € en seis cuotas?",s,[],today).query).toBe("simulate");
  const r=answerAgentQuery(emptyResult({query:"balances",account:"Gastos"}),s,"2026-12",today);
  expect(r.text).toContain("Gastos");expect(r.text).toMatch(/1[. ]?000,00/);
 });
 test("gasto desde cuenta Nómina no se convierte en ingreso; no sustituye una fecha inválida",()=>{
  const s=newState();
  const r=localAgent("He gastado 25 € en Eroski con Nómina",s,[],today);expect(r.actions[0]).toMatchObject({op:"record",kind:"expense"});
  expect(()=>commit(s,[record({date:"2026-02-31"})])).toThrow();
 });
 test("la categoría aprendida prevalece sobre una inferencia de IA, salvo petición explícita",()=>{
  const s=commit(newState(),[record({category:"exp-home"})]);
  const a=record({amount:20,category:"exp-food"});
  expect(resolveAgentActions([a],s,today,"Compra de 20 euros en Eroski")[0]).toMatchObject({category:"exp-home"});
  expect(resolveAgentActions([a],s,today,"Compra Eroski categoría Alimentación")[0]).toMatchObject({category:"exp-food"});
 });
 test("conciliación pasa cuenta y saldo indicado sin crear ningún asiento",()=>{
  const s=newState();const result=localAgent("El saldo real de Gastos es 123,45 euros",s,[],today);
  const r=answerAgentQuery(result,s,"2026-12",today);expect(r.route).toBe("reconcile");expect(r.prefill).toMatchObject({accountId:s.accounts.find(a=>a.name==="Gastos")!.id,closing:123.45});expect(s.transactions).toEqual([]);
 });
 test("el contexto enviado no contiene credenciales, caja completa, saldo inicial ni extracto",()=>{
  const s=commit(newState(),[record()]);
  s.accounts[0]!.institution="PRIVADO ENTIDAD";
  s.transactions[0]!.sourceFile="EXTRACTO_PRIVADO.PDF";
  const raw=JSON.stringify(makeAgentContext(s,"Eroski",[],[],"2026-12"));
  expect(raw).not.toContain("openingBalance");expect(raw).not.toContain("PRIVADO");expect(raw).not.toContain("sourceFile");expect(raw).not.toContain("settings");
  expect(raw).toContain("Eroski");
 });
 test("schema rechaza acciones arbitrarias y campos extra; la instantánea ignora solo preferencias de conversación",()=>{
  expect(agentResultSchema.safeParse({...emptyResult(),actions:[{op:"shell",command:"rm"}]}).success).toBe(false);
  expect(agentResultSchema.safeParse({...emptyResult(),actions:[{...account("A"),secret:"x"}]}).success).toBe(false);
  const s=newState(),snap=agentSnapshot(s);
  s.settings.assistant={provider:"ollama",model:"qwen3:8b",history:[]};
  expect(agentSnapshot(s)).toBe(snap);s.accounts[0]!.openingBalance=25;expect(agentSnapshot(s)).not.toBe(snap);
 });
});
