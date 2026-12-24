import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, CheckCircle2, ChevronDown, Mic, Send, Settings2, Upload, Wallet, FileSearch, CalendarDays, Trash2 } from "lucide-react";
import { accountKinds, accountKindLabels, actionSummary, actionTitle, agentResultSchema, agentSnapshot, answerAgentQuery, applyAgentActions, emptyResult, findMovement, localAgent, makeAgentContext, resolveAgentActions, preferLocalAccountResult, guardAccountResult, type AgentAction, type AgentConfig, type AgentContext, type AgentResult, type AgentRoute, type AgentPrefill } from "../lib/finance-agent";
import type { DownloadState } from "../lib/local-ai";
import { executeAssistantActions, clearAssistantHistory, saveAssistantConfig, saveAssistantTurn } from "../lib/db";
import { localDate } from "../lib/household";
import { euro } from "../lib/finance";

type Props=AgentContext & {month:string;refresh:()=>Promise<void>;go:(page:AgentRoute,prefill?:AgentPrefill)=>void;onTicket:()=>void};
const err=(e:unknown)=>e instanceof Error?e.message:"No se pudo completar.";
const routes:Record<AgentRoute,string>={budget:"Abrir presupuesto",reconcile:"Conciliar saldo",import:"Importar extractos",accounts:"Cuentas y deudas",transactions:"Ver movimientos"};
const txTypes=[["expense","Gasto"],["income","Ingreso"],["transfer","Transferencia"]] as const;
const recModels=["qwen3:8b","qwen3:4b"] as const;

function AISetup({config,state,onConfig,disabled}:{config:AgentConfig;state:AgentContext;onConfig:(config:AgentConfig)=>Promise<void>;disabled:boolean}){
 const bridge=window.contaPlusLocalAI;
 const [expanded,setExpanded]=useState(false),[provider,setProvider]=useState<"ollama"|"lmstudio">(config.provider==="lmstudio"?"lmstudio":"ollama");
 const [models,setModels]=useState<string[]>([]),[model,setModel]=useState(config.model),[status,setStatus]=useState(""),[connected,setConnected]=useState(false),[busy,setBusy]=useState(false);
 const [download,setDownload]=useState<DownloadState|null>(null),[recommended,setRecommended]=useState<typeof recModels[number]>("qwen3:8b");
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 async function detect(p=provider){
  if(!bridge)return;setBusy(true);setStatus("Buscando el motor en tu Mac…");
  try{
   const found=await bridge.listModels(p);
   if(!mounted.current)return;
   setConnected(true);setModels(found);setModel(v=>found.includes(v)?v:found.includes("qwen3:8b")?"qwen3:8b":found.includes("qwen3:4b")?"qwen3:4b":found[0]||"");
   setStatus(found.length?"Conectado. Selecciona y activa el modelo.":"Ollama está abierto, pero aún no hay modelos descargados.");
  }catch{if(mounted.current){setConnected(false);setModels([]);setStatus(p==="ollama"?"No se detecta Ollama. Instálalo o ábrelo y vuelve a comprobar.":"No se detecta el servidor de LM Studio en el puerto 1234.");}}
  finally{if(mounted.current)setBusy(false);}
 }
 useEffect(()=>{
  if(!bridge)return;
  void bridge.downloadStatus().then(d=>{if(mounted.current)setDownload(d);}).catch(()=>{});
  if(config.provider!=="rules")void detect(config.provider);
 },[]);
 useEffect(()=>{
  if(!bridge||download?.state!=="running")return;
  const timer=setInterval(()=>{void bridge.downloadStatus().then(d=>{if(!mounted.current)return;setDownload(d);if(d.state==="done"){setProvider("ollama");void detect("ollama");}}).catch(()=>{});},1200);
  return()=>clearInterval(timer);
 },[download?.state,bridge]);
 const selected=config.provider!=="rules";
 const label=selected?(config.provider==="ollama"?"Ollama":"LM Studio")+" · "+config.model:"Reglas locales · IA sin activar";
 if(!bridge)return <div className="agent-ai-line"><span className="agent-status-dot"/>Modo local por reglas (la IA se conecta desde la app de escritorio).</div>;
 async function setup(action:"download-ollama"|"download-lmstudio"|"open-ollama"){
  try{await bridge!.setup(action);if(action==="open-ollama"){setStatus("Ollama se está abriendo. Pulsa Comprobar conexión.");}}catch(e){setStatus(err(e));}
 }
 async function pull(){
  if(!connected)return;
  try{setDownload(await bridge!.pull(recommended));}catch(e){setStatus(err(e));}
 }
 async function activate(){
  if(!connected||!models.includes(model))return;
  try{await onConfig({provider,model});setExpanded(false);setStatus("IA local activada.");}catch(e){setStatus(err(e));}
 }
 const progress=download?.total?Math.min(100,Math.round(download.completed/download.total*100)):0;
 return <div className="agent-setup">
  <div className="agent-ai-line">
   <span className={"agent-status-dot "+(selected&&connected?"on":"")}/><span><b>{label}</b>{selected&&!connected?" · sin conexión confirmada":""}</span>
   <button type="button" className="secondary-action" onClick={()=>setExpanded(v=>!v)} disabled={disabled}><Settings2 size={16}/> {expanded?"Cerrar configuración":"Configurar IA local"} <ChevronDown size={16}/></button>
  </div>
  {expanded&&<div className="agent-setup-body">
   <div><h3>Tu modelo privado</h3><p>Para tu Mac de 16 GB recomendamos Qwen3 8B (5,2 GB). Si prefieres rapidez o menos memoria, usa Qwen3 4B (2,5 GB). Solo necesitas un motor. Instala Ollama una vez; el modelo se descarga desde aquí.</p></div>
   <div className="agent-choice">
    <button className={provider==="ollama"?"selected":""} disabled={busy||disabled||download?.state==="running"} onClick={()=>{setProvider("ollama");setConnected(false);setModels([]);setStatus("");setModel("");}}>Ollama · recomendado</button>
    <button className={provider==="lmstudio"?"selected":""} disabled={busy||disabled||download?.state==="running"} onClick={()=>{setProvider("lmstudio");setConnected(false);setModels([]);setStatus("");setModel("");}}>LM Studio · alternativa</button>
   </div>
   {provider==="ollama"?<><div className="agent-setup-step"><b>1. Instala y abre Ollama</b><div className="agent-button-strip"><button className="secondary-action" onClick={()=>void setup("download-ollama")}>Descargar Ollama oficial</button><button className="secondary-action" onClick={()=>void setup("open-ollama")}>Abrir Ollama</button><button className="secondary-action" onClick={()=>void detect()} disabled={busy||disabled}>{busy?"Comprobando…":"Comprobar conexión"}</button></div><p className="home-note">Usa Ollama en modo local: desactiva las funciones de nube en su configuración (OLLAMA_NO_CLOUD=1 o disable_ollama_cloud). La aplicación bloquea modelos anunciados como remotos.</p></div>
   <div className="agent-setup-step"><b>2. Descarga el modelo (si no lo tienes)</b><div className="agent-button-strip"><select aria-label="Modelo recomendado" value={recommended} disabled={download?.state==="running"||disabled} onChange={e=>setRecommended(e.target.value as typeof recModels[number])}><option value="qwen3:8b">Qwen3 8B · 5,2 GB</option><option value="qwen3:4b">Qwen3 4B · 2,5 GB</option></select><button className="secondary-action" disabled={!connected||download?.state==="running"||disabled||models.includes(recommended)} onClick={()=>void pull()}>{models.includes(recommended)?"Ya descargado":"Descargar modelo"}</button>{download?.state==="running"&&<button className="secondary-action" onClick={()=>void bridge.cancelPull().then(setDownload).catch(e=>setStatus(err(e)))}>Cancelar descarga</button>}</div>{download&&download.state!=="idle"&&<div role="status"><p>{download.status}{download.state==="running"&&download.total>0?" · "+progress+"% de la capa actual":""}</p>{download.state==="running"&&<progress value={download.total?progress:undefined} max={100}/>}</div>}<p className="home-note">La descarga requiere internet y espacio libre. Después, las consultas se realizan en tu Mac.</p></div></>:<div className="agent-setup-step"><b>1. Abre LM Studio y carga un modelo instruct local</b><p>En Developer, inicia el servidor local (127.0.0.1:1234), sin acceso remoto. Usa un modelo descargado compatible con salidas JSON.</p><div className="agent-button-strip"><button className="secondary-action" onClick={()=>void setup("download-lmstudio")}>Descargar LM Studio</button><button className="secondary-action" disabled={busy||disabled} onClick={()=>void detect()}>{busy?"Comprobando…":"Comprobar conexión"}</button></div></div>}
   <div className="agent-setup-step"><b>{provider==="ollama"?"3":"2"}. Activa el modelo local</b><div className="agent-button-strip"><select aria-label="Modelo local detectado" value={model} disabled={!models.length||disabled} onChange={e=>setModel(e.target.value)}><option value="">Selecciona un modelo</option>{models.map(m=><option key={m} value={m}>{m}</option>)}</select><button className="primary" disabled={!connected||!models.includes(model)||disabled||busy} onClick={()=>void activate()}>Activar asistente IA</button>{selected&&<button className="secondary-action" disabled={disabled} onClick={()=>void onConfig({provider:"rules",model:""}).catch(e=>setStatus(err(e)))}>Desactivar IA</button>}</div>
    <p className="home-note">Al activar, autorizas enviar por conexión local al motor el mensaje, nombres de cuentas y categorías, hasta 25 movimientos relevantes y los 4 últimos intercambios. No se envían archivos, extractos completos ni contraseña. Los motores externos pueden conservar sus propios registros.</p>
   </div>
   {status&&<p className="notice" role="status">{status}</p>}
  </div>}
 </div>;
}

function ActionEditor({action,index,state,all,onChange,onRemove,disabled}:{action:AgentAction;index:number;state:AgentContext;all:AgentAction[];onChange:(a:AgentAction)=>void;onRemove:()=>void;disabled:boolean}){
 const a=action;const patch=(p:Record<string,unknown>)=>onChange({...a,...p} as AgentAction);
 const nameField=(title="Concepto")=>"name" in a&&<label>{title}<input value={a.name} onChange={e=>patch({name:e.target.value})} maxLength={160}/></label>;
 const numberField=(field:"amount"|"count"|"interval"|"billingDay",title:string,min?:number,step=".01")=><label>{title}<input type="number" step={step} {...(min!==undefined?{min}:{})} value={field in a?(a as unknown as Record<string,number|null>)[field]??"":""} placeholder={field==="amount"?"Por indicar":"Opcional"} onChange={e=>patch({[field]:e.target.value===""?null:Number(e.target.value)})}/></label>;
 const options=[...state.accounts.filter(x=>x.active||(a.op==="rename_account"&&x.id===a.account)).map(x=>({value:x.id,label:x.name})),...all.slice(0,index).flatMap(x=>x.op==="create_account"?[{value:x.name,label:x.name+" (nueva)"}]:[])];
 const account=(field:"account"|"destination",title:string,optional=false)=>{
  const raw=field in a?String((a as unknown as Record<string,unknown>)[field]||""):"";
  return <label>{title}<select value={raw} onChange={e=>patch({[field]:e.target.value})}><option value="">{optional?"Sin vincular":"Selecciona una cuenta"}</option>{raw&&!options.some(o=>o.value===raw)&&<option value={raw}>{raw} (revisar)</option>}{options.map((o,i)=><option key={o.value+i} value={o.value}>{o.label}</option>)}</select></label>;
 };
 const category=(kind:string)=>{
  const value="category" in a?a.category:"";
  const cats=[...state.categories.filter(c=>c.type===kind).map(c=>({id:c.id,name:c.name})),...all.slice(0,index).flatMap(c=>c.op==="create_category"&&c.kind===kind?[{id:c.name,name:c.name+" (nueva)"}]:[])];
  return <label>Categoría<select value={value} onChange={e=>patch({category:e.target.value})}><option value="">Selecciona una categoría</option>{value&&!cats.some(c=>c.id===value)&&<option value={value}>{value} (revisar)</option>}{cats.map((c,i)=><option key={c.id+i} value={c.id}>{c.name}</option>)}</select></label>;
 };
 return <fieldset className="agent-action-card" disabled={disabled}>
  <legend>{index+1}. {actionTitle(a)}</legend>
  <div className="agent-action-top"><span>{actionSummary(a)}</span><button type="button" className="icon-btn" title="Quitar de la propuesta" aria-label={"Quitar propuesta "+(index+1)} onClick={onRemove}><Trash2 size={16}/></button></div>
  <div className="form-grid modern-fields">
  {a.op==="create_account"&&<>{nameField("Nombre de la cuenta")}<label>Tipo<select value={a.kind} onChange={e=>patch({kind:e.target.value,destination:"",billingDay:null})}>{accountKinds.map(k=><option key={k} value={k}>{accountKindLabels[k]}</option>)}</select></label>{numberField("amount","Saldo inicial (€)")}<label>Entidad (opcional)<input value={a.institution} onChange={e=>patch({institution:e.target.value})}/></label>{(a.kind==="credit"||a.kind==="paypal")&&account("destination","Cuenta vinculada",true)}{a.kind==="credit"&&<>{numberField("billingDay","Día de liquidación",1,"1")}<p className="span-2 home-note">El saldo deudor de la tarjeta se representa con un importe negativo.</p></>}{a.kind==="savings"&&<p className="span-2 home-note">Ahorro / fondo: su valor registrado no se considera dinero disponible para gastar. Actualízalo manualmente; no se consultan cotizaciones.</p>}</>}
  {a.op==="rename_account"&&<>{account("account","Cuenta")}{nameField("Nuevo nombre")}</>}
  {a.op==="set_opening_balance"&&<>{account("account","Cuenta")}{numberField("amount","Saldo inicial (€)")}</>}
  {a.op==="archive_account"&&<>{account("account","Cuenta a archivar")}<p className="home-note">Conserva su histórico. No se archivará si tiene saldo, deuda o compromisos.</p></>}
  {a.op==="create_category"&&<>{nameField("Nombre de categoría")}<label>Tipo<select value={a.kind} onChange={e=>patch({kind:e.target.value})}>{txTypes.map(([k,t])=><option key={k} value={k}>{t}</option>)}</select></label><label className="check"><input type="checkbox" checked={a.essential} onChange={e=>patch({essential:e.target.checked})}/>Gasto esencial</label></>}
  {(a.op==="record"||a.op==="edit_movement")&&<>
    {a.op==="edit_movement"&&<label className="span-2">Movimiento original<select value={a.reference} onChange={e=>{const t=findMovement(state.transactions,e.target.value);if(t)onChange({...a,reference:t.id,name:t.description,kind:t.type,amount:Math.abs(t.amount),date:t.date,account:t.accountId,destination:t.transferAccountId||"",category:t.categoryId,notes:t.notes||""});else patch({reference:e.target.value});}}><option value="">Selecciona el movimiento original</option>{a.reference&&!state.transactions.some(t=>t.id===a.reference)&&<option value={a.reference}>{a.reference} (revisar)</option>}{state.transactions.filter(t=>!t.transferPairId||t.amount<0).filter((t,i)=>i<150||t.id===a.reference).map(t=><option key={t.id} value={t.id}>{t.date} · {t.description} · {euro.format(t.amount)}</option>)}</select></label>}
    {nameField()}<label>Tipo<select value={a.kind} onChange={e=>patch({kind:e.target.value,category:"",destination:""})}><option value="">Selecciona</option>{txTypes.map(([k,t])=><option key={k} value={k}>{t}</option>)}</select></label>{numberField("amount","Importe (€)",0.01)}<label>Fecha<input type="date" value={a.date} onChange={e=>patch({date:e.target.value})}/></label>{account("account","Cuenta / tarjeta")}{a.kind==="transfer"&&account("destination","Cuenta destino")}{category(a.kind)}<label className="span-2">Notas (opcional)<input value={a.notes} onChange={e=>patch({notes:e.target.value})}/></label>
  </>}
  {a.op==="budget"&&<><label>Presupuesto<select value={a.kind} onChange={e=>patch({kind:e.target.value,category:""})}><option value="income">Ingresos mensuales</option><option value="savings">Ahorro mensual</option><option value="category">Gasto por categoría</option></select></label>{a.kind==="category"&&category("expense")}{numberField("amount","Importe al mes (€)",0)}</>}
  {a.op==="plan"&&<>{nameField()}{numberField("amount",a.recurring?"Importe por periodo (€)":"Coste total (€)",.01)}<label>Primer pago<input type="date" value={a.date} onChange={e=>patch({date:e.target.value})}/></label>{account("account","Cuenta / tarjeta")}{category("expense")}<label>Periodicidad<select value={a.interval??1} onChange={e=>patch({interval:Number(e.target.value)})}>{[1,2,3,6,12].map(i=><option key={i} value={i}>{i===1?"Mensual":"Cada "+i+" meses"}</option>)}</select></label>{!a.recurring&&numberField("count","Número de cuotas",1,"1")}<label className="check"><input type="checkbox" checked={a.recurring} onChange={e=>patch({recurring:e.target.checked,count:e.target.checked?null:1})}/>Recurrente sin fecha final</label><p className="span-2 home-note">No modifica el saldo: los cargos se contabilizan al producirse.</p></>}
  </div>
 </fieldset>;
}

export function FinanceAgent(props:Props){
 const {month,refresh,go,onTicket}=props;
 const state:AgentContext={accounts:props.accounts,categories:props.categories,transactions:props.transactions,settings:props.settings};
 const [config,setConfig]=useState<AgentConfig>({provider:props.settings.assistant?.provider||"rules",model:props.settings.assistant?.model||""});
 const [message,setMessage]=useState(""),[pending,setPending]=useState<AgentAction[]>([]),[source,setSource]=useState(""),[snapshot,setSnapshot]=useState(""),[explanation,setExplanation]=useState(""),[status,setStatus]=useState(""),[busy,setBusy]=useState(false),[route,setRoute]=useState<AgentRoute|undefined>(),[prefill,setPrefill]=useState<AgentPrefill|undefined>();
 const history=props.settings.assistant?.history||[];
 const [showHistory,setShowHistory]=useState(false);
 const live=useRef(true),working=useRef(false),scroll=useRef<HTMLDivElement>(null);
 useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
 useEffect(()=>{if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[history.length,source,explanation]);
 const preview=useMemo(()=>{
  if(!pending.length)return null;
  let id=0;
  try{if(snapshot!==agentSnapshot(state))return {error:"Los datos se han modificado. Vuelve a interpretar antes de guardar."};return {summaries:applyAgentActions(state,pending,localDate(),()=>`00000000-0000-4000-8000-${String(++id).padStart(12,"0")}` as `${string}-${string}-${string}-${string}-${string}`).summaries};}catch(e){return {error:err(e)};}
 },[pending,snapshot,props.accounts,props.categories,props.transactions,props.settings]);
 async function changeConfig(next:AgentConfig){await saveAssistantConfig(next);if(!live.current)return;setConfig(next);await refresh();}
 async function analyze(value=message){
  const input=value.trim();if(!input||working.current)return;
  if(input.length>2000){setStatus("Divide la petición en instrucciones de hasta 2.000 caracteres.");return;}
  working.current=true;setBusy(true);setStatus("");setRoute(undefined);setPrefill(undefined);
  const oldPending=pending;const oldSource=source;
  setSource(oldPending.length?oldSource+"\n"+input:input);setMessage("");setExplanation(config.provider==="rules"?"Preparando propuesta local…":"Interpretando con el modelo local…");
  try{
   let result:AgentResult;let origin="";
   const fallback=localAgent(input,state,oldPending);
   // Exact account setup and known clarifications work even before the model is installed.
   if(preferLocalAccountResult(input,fallback,oldPending)){result=fallback;origin="Instrucción de cuentas interpretada directamente · no se ha registrado ningún movimiento.";}
   else if(config.provider!=="rules"&&config.model&&window.contaPlusLocalAI?.plan){
    try{
     const raw=await window.contaPlusLocalAI.plan({provider:config.provider,model:config.model,message:input,context:makeAgentContext(state,input,history,oldPending,month)});
     result=guardAccountResult(input,fallback,agentResultSchema.parse(raw),oldPending);
     origin="Propuesta del modelo local. Revisa cada dato.";
    }catch{result=fallback;origin="No se pudo obtener una propuesta de la IA local; se han utilizado reglas. Para instrucciones complejas, comprueba el motor.";}
   } else {result=fallback;origin="Interpretado por reglas locales.";}
   result=guardAccountResult(input,fallback,result,oldPending);
   if(!live.current)return;
   if(result.actions.length){
    const actions=resolveAgentActions(result.actions,state,localDate(),input);
    setPending(actions);setSnapshot(agentSnapshot(state));
    setExplanation(result.question||"Revisa las instrucciones. No he guardado nada.");
    setStatus(origin);
   }else{
    // Do not discard an unfinished proposal for an unrelated query.
    if(oldPending.length){setPending(oldPending);setSource(oldSource);setExplanation("Tu propuesta sigue pendiente de confirmación. "+(result.question||answerAgentQuery(result,state,month).text));setStatus("Puedes corregir la propuesta o cancelarla antes de iniciar otro registro.");return;}
    const reply=answerAgentQuery(result,state,month);
    setExplanation("");setSource("");setPending([]);setStatus(origin);setRoute(reply.route);setPrefill(reply.prefill);
    await saveAssistantTurn({input,reply:reply.text});await refresh();
   }
  }catch(e){if(live.current){setStatus(err(e));setExplanation("No he guardado ningún cambio.");}}
  finally{working.current=false;if(live.current)setBusy(false);}
 }
 async function confirm(){
  if(!pending.length||preview?.error||working.current)return;
  working.current=true;setBusy(true);setStatus("");
  try{
   const summaries=await executeAssistantActions(pending,snapshot,source);
   if(!live.current)return;setPending([]);setSource("");setExplanation("");setMessage("");setStatus("Guardado correctamente · "+summaries.length+(summaries.length===1?" instrucción.":" instrucciones.")+" Puedes revisar los datos en sus secciones.");
   try{await refresh();}catch{setStatus("Las instrucciones se guardaron. Vuelve a abrir la vista para actualizar los datos.");}
  }catch(e){if(live.current)setStatus(err(e));}
  finally{working.current=false;if(live.current)setBusy(false);}
 }
 function cancel(){setPending([]);setSource("");setExplanation("");setStatus("Propuesta cancelada. No se han modificado tus datos.");}
 const examples=["Crea las cuentas \"Gastos\", \"Nómina\" y \"Laboral\"","He gastado 85 € en Eroski con Gastos","Presupuesta 350 € al mes para alimentación","¿Cuánto puedo gastar este mes?"];
 return <section className="panel agent-panel">
  <div className="agent-panel-title"><div className="agent-avatar"><Bot size={24}/></div><div><h2>Tu asistente financiero</h2><p>Único chat para crear cuentas, registrar gastos, corregir movimientos y consultar tu presupuesto. Revisa y confirma antes de guardar.</p></div></div>
  <AISetup config={config} state={state} onConfig={changeConfig} disabled={busy||!!pending.length}/>

  {history.length>0&&<div className="agent-history-head"><button className="secondary-action" disabled={busy} onClick={()=>setShowHistory(v=>!v)}>{showHistory?"Mostrar solo el último":"Ver conversación ("+history.length+")"}</button><button className="secondary-action" disabled={busy||!!pending.length} onClick={async()=>{if(!window.confirm("¿Borrar la conversación guardada? No se borrarán cuentas ni movimientos."))return;try{await clearAssistantHistory();await refresh();}catch(e){setStatus(err(e));}}}>Limpiar conversación</button></div>}
  {(history.length>0||source)&&<div className="conversation agent-conversation" ref={scroll} aria-live="polite">
   {(showHistory?history:history.slice(-1)).map((h,i)=><div className="conversation-pair" key={i}><div className="user-bubble">{h.input}</div><div className="assistant-bubble"><Bot size={18}/><span>{h.reply}</span></div></div>)}
   {source&&<div className="conversation-pair"><div className="user-bubble">{source}</div><div className="assistant-bubble"><Bot size={18}/><span>{explanation}</span></div></div>}
  </div>}
  {route&&<button className="secondary-action agent-route" onClick={()=>go(route,prefill)}>{routes[route]}</button>}
  {pending.length>0&&<div className="agent-proposal">
   <div className="panel-head"><div><h2>Revisión de instrucciones ({pending.length})</h2><p>No se ha guardado ningún cambio.</p></div><button className="secondary-action" disabled={busy} onClick={cancel}>Cancelar lote</button></div>
   {pending.some(a=>a.op==="create_account"&&a.amount===null)&&<div className="agent-balance-note"><p><b>Saldo inicial:</b> introduce el saldo justo antes del primer movimiento que vayas a contabilizar. Si importas histórico, usar el saldo actual duplicaría importes.</p><button className="secondary-action" disabled={busy} onClick={()=>setPending(p=>p.map(a=>a.op==="create_account"&&a.amount===null?{...a,amount:0}:a))}>Poner saldos pendientes a 0 € (los ajustarás después)</button></div>}
   <div className="agent-action-list">{pending.map((a,i)=><ActionEditor key={i+"-"+a.op} action={a} index={i} state={state} all={pending} disabled={busy} onChange={next=>setPending(p=>p.map((x,j)=>i===j?next:x))} onRemove={()=>{if(pending.length===1)cancel();else setPending(p=>p.filter((_,j)=>i!==j));}}/>)}</div>
   {preview?.error?<p role="status" className="notice">{preview.error}</p>:<div className="agent-ready"><CheckCircle2 size={18}/> Datos válidos. Se guardarán todas las instrucciones juntas.</div>}
   <button className="primary" disabled={busy||!!preview?.error} onClick={()=>void confirm()}><CheckCircle2 size={18}/> {busy?"Trabajando…":"Confirmar y guardar "+pending.length+(pending.length===1?" instrucción":" instrucciones")}</button>
  </div>}
  <form className="chat-input agent-composer" onSubmit={e=>{e.preventDefault();void analyze();}}>
   <label htmlFor="agent-input">{pending.length?"Corrige la propuesta con tus palabras":"Escribe aquí tus instrucciones"}</label>
   <textarea id="agent-input" value={message} maxLength={2000} onChange={e=>setMessage(e.target.value)} disabled={busy} rows={3} placeholder={pending.length?"Por ejemplo: pon todos los saldos iniciales a cero":"Crea varias cuentas: Gastos, Nómina y Laboral. También puedes registrar o corregir gastos y configurar el presupuesto…"}/>
   <div className="agent-composer-actions"><div className="agent-button-strip"><button type="button" className="secondary-action" disabled={busy||!!pending.length} onClick={onTicket}><Upload size={17}/> Ticket</button><button type="button" className="secondary-action" disabled={busy||!!pending.length} onClick={()=>go("import")}><FileSearch size={17}/> Extracto</button><button type="button" className="secondary-action" disabled={busy||!!pending.length} onClick={()=>{document.getElementById("agent-input")?.focus();setStatus("Usa el Dictado de macOS desde el teclado. ContaPlus no solicita acceso al micrófono.");}}><Mic size={17}/> Dictado</button></div><button type="submit" className="primary" disabled={busy||!message.trim()}><Send size={17}/> {busy?"Interpretando…":pending.length?"Ajustar propuesta":"Enviar"}</button></div>
  </form>
  {!history.length&&!source&&<div className="agent-welcome"><b>Prueba con una instrucción:</b><div className="example-chips">{examples.map(text=><button type="button" key={text} disabled={busy} onClick={()=>void analyze(text)}>{text}</button>)}</div></div>}
  {status&&<p className="notice agent-notice" role="status">{status}</p>}
  <div className="agent-footer">Datos cifrados · Ningún cambio sin confirmación · Conversación guardada en tu caja local</div>
 </section>;
}
