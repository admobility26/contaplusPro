import {useState} from "react";
import type {Account,AppSettings,Category,Transaction,TxType} from "../types";
import {euro} from "../lib/finance";
import {localDate,projectBudget,shiftMonth,type DraftEntry,type ScheduledObligation} from "../lib/household";
import {spendingOverview,simulatePurchase} from "../lib/assistant-practical";
import {Wallet, CalendarDays, CheckCircle2, Trash2} from "lucide-react";
const monthLabel=(m:string)=>new Intl.DateTimeFormat("es-ES",{month:"long",year:"numeric"}).format(new Date(m+"-01T12:00:00"));
const dateLabel=(d:string)=>d.split("-").reverse().join("/");
const kindLabel=(p:ScheduledObligation)=>p.kind==="recurring"?"Recibo estimado":p.kind==="installment"?"Cuota estimada":"Pago previsto";
type FinancialProps={accounts:Account[];transactions:Transaction[];categories:Category[];settings:AppSettings};
export function SpendingCard({accounts,transactions,categories,settings,onBudget,onReview}:FinancialProps&{onBudget:()=>void;onReview:()=>void}) {
  const x=spendingOverview(accounts,transactions,categories,settings);
  const pending=transactions.filter(t=>!t.reviewed).length;
  return <section className="spending-card panel">
    <div className="spending-main"><div>
      <span className="spending-label"><Wallet size={19}/> Margen para gastar hasta fin de mes</span>
      <strong className={x.available===null?"":x.balance<0?"danger-text":"positive"}>{x.available===null?"Sin datos suficientes":euro.format(x.available)}</strong>
      <p>{x.available===null?"Completa el presupuesto o importa meses anteriores para calcular una estimación.":x.balance<0?`Faltan ${euro.format(-x.balance)} para cubrir la reserva y gastos previstos.`:`Equivale a unos ${euro.format(x.daily!)} al día durante los ${x.days} días restantes (incluido hoy).`}</p>
    </div><button className="secondary-action" onClick={onBudget}>Ver presupuesto</button></div>
    <div className="spending-grid">
      <div><small>Dinero contabilizado (sin ahorro)</small><b>{euro.format(x.cash)}</b></div>
      <div><small>Gastos todavía previstos</small><b>{euro.format(x.remaining)}</b></div>
      <div><small>Objetivo de ahorro reservado</small><b>{euro.format(x.reserve)}</b></div>
      <div><small>Reserva prudente de tarjeta</small><b>{euro.format(x.cardReserve)}</b></div>
    </div>
    <p className="home-note">Estimación prudente: no suma ingresos futuros ni cuentas de ahorro ({euro.format(x.savings)}). Reserva toda la deuda de tarjetas conocida; puede ser mayor que el próximo recibo. Incluye pagos previstos y gasto habitual restante; verifica préstamos, cargos de tarjeta y liquidaciones no registrados. No es el saldo bancario disponible.</p>
    {(x.report.alerts.length+x.report.recurringAlerts.length)>0&&<p className="notice">{x.report.alerts.length+x.report.recurringAlerts.length} avisos de presupuesto o recibos que han variado. <button className="secondary-action" onClick={onBudget}>Revisar avisos</button></p>}
    <div className="spending-review"><button className="secondary-action" onClick={onReview}><CheckCircle2 size={17}/> {pending ? `${pending} movimientos por revisar`:"Revisar movimientos"}</button></div>
  </section>;
}
export function PaymentCalendar({report,accounts,compact=false,onBudget}:{report:ReturnType<typeof projectBudget>;accounts:Account[];compact?:boolean;onBudget?:()=>void}) {
  const [offset,setOffset]=useState(0);
  const month=report.forecast[offset]!;
  const items=compact?report.forecast.flatMap(m=>m.payments).filter(p=>p.remaining>0):month.payments;
  const visible=compact?items.slice(0,5):items;
  return <section className="panel payment-calendar">
    <div className="panel-head"><div><h2><CalendarDays size={20}/> {compact?"Próximos pagos":"Calendario de pagos"}</h2><p>{monthLabel(month.month)} · pendiente estimado <b>{euro.format(month.pendingScheduled)}</b></p></div>
    {compact? <button className="secondary-action" onClick={onBudget}>Ver todos</button>: <select aria-label="Mes del calendario" value={offset} onChange={e=>setOffset(Number(e.target.value))}>{report.forecast.map((m,i)=><option key={m.month} value={i}>{monthLabel(m.month)}</option>)}</select>}</div>
    {!visible.length?<p className="empty">No hay pagos {compact?"pendientes identificados":"identificados este mes"}.</p>:visible.map(p=><div key={p.id} className="home-list-row calendar-row">
      <div className="calendar-date"><b>{p.date.slice(8)}</b><small>{p.date.slice(5,7)}/{p.date.slice(0,4)}</small></div>
      <div><b>{p.description}</b><small>{kindLabel(p)}{p.ordinal&&p.count?` · cuota ${p.ordinal}/${p.count}`:""} · {accounts.find(a=>a.id===p.accountId)?.name||"Cuenta"}{p.remaining===0?" · cubierto por movimientos coincidentes":p.date<localDate()?" · fecha ya pasada":""}</small></div>
      <strong className={p.remaining>0&&p.date<localDate()?"danger-text":""}>{euro.format(p.remaining)}{p.remaining!==p.amount&&<small>de {euro.format(p.amount)}</small>}</strong>
    </div>)}
    {compact&&items.length>visible.length&&<p className="home-note">Hay {items.length-visible.length} pagos más.</p>}
    <p className="home-note">Las fechas de pagos inferidos son aproximadas. Un pago solo se considera cubierto cuando coincide en cuenta, categoría y concepto; las previsiones no alteran el saldo.</p>
  </section>;
}
export function PurchaseSimulator({report,settings}:{report:ReturnType<typeof projectBudget>;settings:AppSettings}) {
  const [amount,setAmount]=useState("");
  const [count,setCount]=useState("6");
  const [start,setStart]=useState(report.forecast[0]!.month);
  const sim=simulatePurchase(report,Number(amount),Number(count),start,settings.monthlySavingsTarget);
  return <section className="panel">
    <h2>¿Qué pasaría si compro a plazos?</h2>
    <p>Simula sin registrar ningún pago. Indica el coste total, incluidos intereses y comisiones.</p>
    <div className="form-grid modern-fields">
      <label>Total a pagar (€)<input type="number" min=".01" step=".01" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="300"/></label>
      <label>Número de cuotas<input type="number" min="1" max="120" value={count} onChange={e=>setCount(e.target.value)}/></label>
      <label>Primer mes<select value={start} onChange={e=>setStart(e.target.value)}>{Array.from({length:12},(_,i)=>shiftMonth(report.forecast[0]!.month,i)).map(m=><option key={m} value={m}>{monthLabel(m)}</option>)}</select></label>
    </div>
    {sim ? <>
      <p className="notice">Cuota: <b>{euro.format(sim.quota)}</b>{sim.last!==sim.quota?` · última ${euro.format(sim.last)}`:""}. {report.meaningful ? `${sim.negative} meses con margen negativo tras reservar el objetivo de ahorro.`:"Sin datos suficientes para valorar su impacto."} {sim.outside>0?`Quedan ${sim.outside} cuotas fuera de los próximos 12 meses.`:""}</p>
      <div className="simulation-list">{sim.rows.filter(p=>p.quota>0).map(p=><div key={p.month} className="home-list-row"><div><b>{monthLabel(p.month)}</b><small>Pagos ya previstos {euro.format(p.planned)} + nueva cuota {euro.format(p.quota)}</small></div><strong className={p.after<0?"danger-text":"positive"}>{report.meaningful?euro.format(p.after):"—"}</strong></div>)}</div>
      <p className="home-note">Margen estimado después de gastos y ahorro, no autorización de compra. Comprueba el saldo, los gastos aún no registrados y toda la deuda.</p>
    </>:amount!==""&&<p className="notice">Introduce un importe y un número de cuotas válidos.</p>}
  </section>;
}
export function BatchEditor({entries,accounts,categories,onChange,onSave,onCancel,busy}:{entries:{raw:string;draft:DraftEntry}[];accounts:Account[];categories:Category[];onChange:(entries:{raw:string;draft:DraftEntry}[])=>void;onSave:()=>void;onCancel:()=>void;busy:boolean}) {
  const patch=(i:number,d:Partial<DraftEntry>)=>onChange(entries.map((r,j)=>i===j?{...r,draft:{...r.draft,...d}}:r));
  const selectAccount=(value:string,onSelect:(v:string)=>void,exclude="")=><select value={value} onChange={e=>onSelect(e.target.value)}><option value="">Selecciona cuenta/tarjeta</option>{accounts.filter(a=>a.active&&a.id!==exclude).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>;
  return <section className="draft-box batch-editor">
    <div className="panel-head"><h2>{entries.length} movimientos · revisa y guarda juntos</h2><button className="secondary-action" disabled={busy} onClick={onCancel}>Cancelar</button></div>
    <label className="modern-label">Cuenta para los movimientos sin cuenta {selectAccount("",id=>onChange(entries.map(r=>!r.draft.accountId&&r.draft.type!=="transfer"?{...r,draft:{...r.draft,accountId:id}}:r)))}</label>
    {entries.map((r,i)=><div className="batch-entry" key={i}>
      <div className="panel-head"><b>Movimiento {i+1}</b><button className="icon-btn danger" title="Quitar de la propuesta" aria-label={`Quitar movimiento ${i+1}`} disabled={busy} onClick={()=>onChange(entries.filter((_,j)=>i!==j))}><Trash2 size={17}/></button></div>
      {r.draft.plan&&<p className="notice">Este es un pago futuro. Quítalo del lote y regístralo individualmente como previsión.</p>}
      <fieldset disabled={busy} className="movement-fields"><div className="form-grid modern-fields">
        <label className="span-2">Concepto<input value={r.draft.description} onChange={e=>patch(i,{description:e.target.value})}/></label>
        <label>Tipo<select value={r.draft.type} onChange={e=>patch(i,{type:e.target.value as TxType,categoryId:"",transferAccountId:""})}><option value="">Selecciona</option><option value="expense">Gasto</option><option value="income">Ingreso</option><option value="transfer">Transferencia</option></select></label>
        <label>Importe (€)<input type="number" min=".01" step=".01" value={r.draft.amount??""} onChange={e=>patch(i,{amount:e.target.value===""?null:Number(e.target.value)})}/></label>
        <label>Cuenta o tarjeta{selectAccount(r.draft.accountId,id=>patch(i,{accountId:id}))}</label>
        {r.draft.type==="transfer"&&<label>Cuenta destino{selectAccount(r.draft.transferAccountId,id=>patch(i,{transferAccountId:id}),r.draft.accountId)}</label>}
        <label>Categoría<select value={r.draft.categoryId} onChange={e=>patch(i,{categoryId:e.target.value})}><option value="">Selecciona categoría</option>{categories.filter(c=>c.type===r.draft.type).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Fecha<input type="date" value={r.draft.date} onChange={e=>patch(i,{date:e.target.value})}/></label>
      </div></fieldset>
    </div>)}
    <button className="primary" disabled={busy||!entries.length||entries.some(r=>r.draft.plan)} onClick={onSave}><CheckCircle2 size={18}/> Confirmar y guardar {entries.length} movimientos</button>
    <p className="home-note">Se guardan todos juntos o ninguno si hay algún error. Puedes corregir cualquier dato primero.</p>
  </section>;
}
