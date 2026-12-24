import { useState, useEffect } from "react";
import type {AgentPrefill} from "../lib/finance-agent";
import {isRustDesktop} from "../lib/rust-bridge";
import { FinanceAgent } from "./FinanceAgent";
import { parseBatch, receiptDraft, spendingOverview, simulatePurchase, applyHabitualAccount } from "../lib/assistant-practical";
import { learnedCategory } from "../lib/classification";
import { SpendingCard, PaymentCalendar, PurchaseSimulator, BatchEditor } from "./PracticalTools";
import { applyAISuggestion, type AIProvider } from "../lib/local-ai";
import type {
  Account,
  AppSettings,
  Category,
  ImportCandidate,
  PlannedPayment,
  ReconciliationChange,
  Transaction,
  TxType,
} from "../types";
import {
  applyReconciliation,
  saveSettings,
  saveTransactionEntry,
  saveTransactionEntries,
  setQuickAccountPreference,
  undoReconciliation,
} from "../lib/db";
import { euro } from "../lib/finance";
import {
  balanceAt,
  dayBefore,
  localDate,
  money,
  normalize,
  parseEntry,
  paymentOccurs,
  projectBudget,
  reconcileStatement,
  shiftMonth,
  validDate,
  type DraftEntry,
} from "../lib/household";
import { extractPdfText, parseCsv, parseBankTextDetailed } from "../lib/parser";
import { ocrPdf, ocrImage } from "../lib/ocr";
import {
  Bot,
  CalendarDays,
  CheckCircle2,
  FileSearch,
  Send,
  Wallet,
  Mic,
  Upload,
  Undo2,
  Camera,
} from "lucide-react";

type Props = {
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  settings: AppSettings;
  month: string;
  refresh: () => Promise<void>;
};
const uid = () => crypto.randomUUID();
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "No se pudo completar la operación.";
const moneyInput = (value: string) =>
  value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : NaN;
const fmtMonth = (m: string) =>
  new Intl.DateTimeFormat("es-ES", { month: "short", year: "numeric" }).format(
    new Date(m + "-01T12:00:00"),
  );
const reportTone = (n: number) => (n < 0 ? "danger-text" : "positive");
function AccountSelect({
  accounts,
  value,
  onChange,
  omit,
}: {
  accounts: Account[];
  value: string;
  onChange: (s: string) => void;
  omit?: string;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} required>
      <option value="">Selecciona cuenta o tarjeta</option>
      {accounts
        .filter((a) => a.active && a.id !== omit)
        .map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
    </select>
  );
}
function CategorySelect({
  categories,
  type,
  value,
  onChange,
}: {
  categories: Category[];
  type: TxType | "";
  value: string;
  onChange: (s: string) => void;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} required>
      <option value="">Selecciona categoría</option>
      {categories
        .filter((c) => c.type === type)
        .map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
    </select>
  );
}
function Mini({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="home-mini">
      <span>{label}</span>
      <strong className={tone}>{value}</strong>
    </div>
  );
}
type LocalSpeech = {
  processLocally: boolean;
  lang: string;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
};
type LocalSpeechConstructor = {
  new (): LocalSpeech;
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
};
export function AssistantPage(
  props: Props & { go: (page: "budget" | "reconcile" | "import" | "accounts" | "transactions",prefill?:AgentPrefill) => void; editMovement: (id:string)=>void; openReview:()=>void },
) {
  const { accounts, categories, transactions, settings, month, refresh, go, editMovement,openReview } = props;
  const [quickVisible,setQuickVisible]=useState(false);
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState<DraftEntry | null>(null);
  const [batch,setBatch]=useState<{raw:string;draft:DraftEntry}[]>([]);
  const [receiptText,setReceiptText]=useState("");
  const [receiptStatus,setReceiptStatus]=useState("");
  const [receiptSource,setReceiptSource]=useState("");
  const [quickAccount,setQuickAccount]=useState(settings.household?.quickAccountId&&accounts.some(a=>a.active&&a.id===settings.household?.quickAccountId)?settings.household.quickAccountId:"");
  const [receiptBusy,setReceiptBusy]=useState(false);
  const [answer, setAnswer] = useState("");
  const [history, setHistory] = useState<{ input: string; reply: string; transactionId?:string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [engine, setEngine] = useState<"rules" | AIProvider>(settings.assistant?.provider||"rules");
  const [models, setModels] = useState<string[]>(settings.assistant?.model?[settings.assistant.model]:[]);
  const [model, setModel] = useState(settings.assistant?.model||"");
  useEffect(()=>{setEngine(settings.assistant?.provider||"rules");setModels(settings.assistant?.model?[settings.assistant.model]:[]);setModel(settings.assistant?.model||"");},[settings.assistant?.provider,settings.assistant?.model]);
  const [aiStatus, setAIStatus] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [aiBusy, setAIBusy] = useState(false);
  const [repeat, setRepeat] = useState("1");
  const [indefinite, setIndefinite] = useState(false);
  const report = projectBudget(transactions, categories, settings, month);
  const currentOverview=spendingOverview(accounts,transactions,categories,settings);
  const set = (change: Partial<DraftEntry>) => setDraft((d) => (d ? { ...d, ...change } : d));
  function reply(input: string, text: string, transactionId?:string) {
    setHistory((h) => [...h, { input, reply: text, ...(transactionId ? {transactionId} : {}) }]);
    setAnswer("");
  }
  async function detectModels() {
    if (engine === "rules" || !window.contaPlusLocalAI) return;
    setLoadingModels(true);
    setModels([]);
    setModel("");
    try {
      const found = await window.contaPlusLocalAI.listModels(engine);
      setModels(found);
      setModel(found[0] || "");
      setAIStatus(found.length ? "Motor conectado. Selecciona un modelo local." : "No se encontraron modelos locales. Descarga y carga uno en el motor.");
    } catch {
      setAIStatus("No se pudo conectar. Abre el motor y comprueba su servidor local.");
    } finally { setLoadingModels(false); }
  }
  async function analyze(input = message) {
    if (aiBusy || busy || receiptBusy) return;
    const text = input.trim();
    if (!text) return;
    const n = normalize(text);
    setDraft(null);setBatch([]);setReceiptText("");setReceiptStatus("");setReceiptSource("");
    setAnswer("");
    setMessage(text);
    const question=text.includes("?") || /^(?:puedo|cuanto|cuantos|como|que|cuando|por que|cual)\b/.test(n);
    if(question && /(?:cuotas|plazos|fraccionad)/.test(n) && /\b(?:comprar|compra|permitirme|pagar|simular|puedo)\b/.test(n)) {
      const proposed=parseEntry(text,accounts,categories,transactions);
      const sim=proposed.amount&&proposed.plan ? simulatePurchase(currentOverview.report,proposed.amount,proposed.installmentCount,localDate().slice(0,7),settings.monthlySavingsTarget):null;
      reply(text,sim? `Cuota estimada: ${euro.format(sim.quota)}${sim.last!==sim.quota?"; última "+euro.format(sim.last):""}. ${currentOverview.report.meaningful?sim.negative+" meses con margen negativo tras reservar ahorro dentro de los próximos 12 meses.":"Necesito un presupuesto revisado para estimar el impacto."} No he registrado ningún movimiento. Consulta Presupuesto y cuotas para ver el detalle.`:"Indica el coste total y el número de cuotas; por ejemplo: ¿Puedo comprar algo de 300 € en seis cuotas?");
      setMessage("");return;
    }
    if(question && /\b(?:puedo gastar|disponible|cuanto puedo|cuanto dinero)\b/.test(n)) {
      reply(text,currentOverview.available===null?"Todavía faltan datos del presupuesto. Completa los ingresos y gastos o importa extractos anteriores.":`Estimación de margen hasta fin de mes: ${euro.format(currentOverview.available)} (${euro.format(currentOverview.daily!)} al día). No contabilizo ingresos futuros y reservo ${euro.format(currentOverview.remaining)} para gastos, ${euro.format(currentOverview.reserve)} para ahorro y ${euro.format(currentOverview.cardReserve)} para tarjetas. Verifica los saldos reales.`);
      setMessage("");return;
    }
    if(question && /\b(?:ahorrar|ahorro|reducir)\b/.test(n)) {
      const optional=currentOverview.report.monthly.filter(c=>!c.essential&&c.actual>0).sort((a,b)=>b.actual-a.actual).slice(0,3);
      reply(text,optional.length?`Revisa primero tus gastos no esenciales de este mes: ${optional.map(c=>c.name+" "+euro.format(c.actual)).join(" · ")}. ${currentOverview.report.recommendations.join(" ")} Comprueba qué compras puedes posponer antes de reducir obligaciones básicas.`:"Aún no hay gastos opcionales registrados para recomendar cambios concretos.");setMessage("");return;
    }
    if(question && /\b(?:cuadra|desfase|concili|diferencia)\w*/.test(n)) {
      reply(text,"Introduce el saldo real y el extracto en Conciliar saldo: compararé fechas, conceptos e importes sin modificar nada hasta tu confirmación.");setMessage("");return;
    }
    if(question && /\b(?:cuando|proximos|pendientes|recibos|terminare)\b/.test(n)) {
      const payments=currentOverview.report.forecast.flatMap(m=>m.payments).filter(p=>p.remaining>0);
      reply(text,payments.length?"Próximos pagos identificados: "+payments.slice(0,6).map(p=>p.date+" · "+p.description+" "+euro.format(p.remaining)).join(" | ")+". Consulta el calendario para ver las demás cuotas. Fechas estimadas.":"No hay pagos pendientes identificados. Añade las previsiones conocidas.");setMessage("");return;
    }
    if (
      /\b(?:cuanto|cuantos|cual|como|que)\b/.test(n) &&
      /\b(?:gastos|gastado|presupuesto|ahorro|cuotas|saldo|puedo|prevision|gastar|pagos)\b/.test(n)
    ) {
      if (/\bsaldo\b/.test(n))
        reply(
          text,
          accounts
            .filter((a) => a.active)
            .map((a) => a.name + ": " + euro.format(balanceAt(a, transactions, localDate())))
            .join(" · ") + " (saldo contabilizado; concilia con el banco).",
        );
      else if (/\bcuotas\b/.test(n))
        reply(
          text,
          "Pagos planificados e inferidos de " +
            fmtMonth(month) +
            ": " +
            euro.format(report.forecast[0]!.planned) +
            ". Consulta el presupuesto para conocer los pagos de los próximos meses.",
        );
      else if (!report.meaningful)
        reply(
          text,
          "Necesito movimientos de meses anteriores o un presupuesto introducido para estimar el margen con fiabilidad. Puedes importar un extracto o configurar tu presupuesto.",
        );
      else
        reply(
          text,
          `En ${fmtMonth(month)} llevas ${euro.format(report.actualExpense)} de gasto registrado. Previsión de ingresos ${euro.format(report.income)}, gasto ${euro.format(report.forecast[0]!.expense)} y margen antes del objetivo de ahorro ${euro.format(report.forecastMargin)}. Es una estimación, no el saldo bancario disponible.`,
        );
      setMessage("");
      return;
    }
    if(question) {reply(text,"Puedo ayudarte a registrar movimientos, consultar el margen, revisar gastos, pagos y simular cuotas. Reformula la pregunta o abre el presupuesto.");setMessage("");return;}
    const multiple=parseBatch(text,accounts,categories,transactions);
    if(multiple.length) {
      setBatch(multiple.map(r=>({...r,draft:applyHabitualAccount(r.draft,r.raw,accounts,quickAccount)})));
      if(engine!=="rules")setAIStatus("Lote interpretado con reglas y categorías aprendidas. Revisa cada fila.");
      setAnswer("Revisa los importes, cuentas y categorías. Los pagos futuros se registran por separado.");
      return;
    }
    let next = parseEntry(text, accounts, categories, transactions);
    next=applyHabitualAccount(next,text,accounts,quickAccount);
    if (engine !== "rules" && model && window.contaPlusLocalAI) {
      setAIBusy(true);
      setAIStatus("Interpretando con el modelo local…");
      try {
        const suggestion = await window.contaPlusLocalAI.interpret({
          provider:engine, model, message:text,
          categories:categories.map(({id,name,type})=>({id,name,type})),
        });
        next = applyAISuggestion(next, suggestion, categories);
        const remembered=learnedCategory(next.description,next.type,categories,transactions);
        if(remembered)next={...next,categoryId:remembered.id};
        setAIStatus("Propuesta revisada por IA local. Comprueba los datos antes de guardar.");
      } catch {
        setAIStatus("La IA no pudo interpretar la consulta. Se utiliza el asistente por reglas.");
      } finally { setAIBusy(false); }
    } else if (engine !== "rules") {
      setAIStatus("Sin modelo seleccionado: se utiliza el asistente por reglas.");
    }
    setDraft(next);
    setIndefinite(false);
    setRepeat("1");
  }
  async function dictate() {
    if (window.location.protocol === "contaplus:" || isRustDesktop()) {
      document.getElementById("entry-message")?.focus();
      setAnswer("Puedes dictar con la función Dictado de macOS desde el teclado. Configúrala en Ajustes del Sistema → Teclado → Dictado. ContaPlus no accede al micrófono directamente.");
      return;
    }
    try {
      const browser = window as unknown as {
        SpeechRecognition?: LocalSpeechConstructor;
        webkitSpeechRecognition?: LocalSpeechConstructor;
      };
      const Speech = browser.SpeechRecognition || browser.webkitSpeechRecognition;
      if (
        !Speech?.available ||
        (await Speech.available({ langs: ["es-ES"], processLocally: true })) !== "available"
      ) {
        setAnswer(
          "El dictado íntegramente local en español no está disponible en este navegador. Escribe el movimiento o usa el teclado.",
        );
        return;
      }
      const recognition = new Speech();
      if (!("processLocally" in recognition)) {
        setAnswer("No se admite reconocimiento de voz local.");
        return;
      }
      recognition.processLocally = true;
      recognition.lang = "es-ES";
      recognition.onresult = (e) => {
        const transcript = e.results[0]?.[0]?.transcript;
        if (transcript) setMessage(transcript);
        setAnswer("Comprueba el dictado y pulsa Interpretar.");
      };
      recognition.onerror = () => setAnswer("No se pudo realizar el dictado local.");
      recognition.start();
      setAnswer("Escuchando…");
    } catch {
      setAnswer("El dictado local no está disponible.");
    }
  }
  async function readReceipt(file:File) {
    if(busy||aiBusy||receiptBusy)return;
    setReceiptBusy(true);setReceiptText("");setDraft(null);setBatch([]);setAnswer("");setReceiptSource("");
    try {
      const text=await ocrImage(file,(p,m)=>setReceiptStatus(`Leyendo ticket localmente · ${m} ${Math.round(p*100)}%`));
      setReceiptText(text);
      let next=receiptDraft(text,accounts,categories,transactions);
      if(quickAccount)next.accountId=quickAccount;
      if(engine!=="rules"&&model&&window.contaPlusLocalAI&&next.description!=="Ticket") {
        try {
          const suggestion=await window.contaPlusLocalAI.interpret({provider:engine,model,message:"Gasto en "+next.description,categories:categories.map(({id,name,type})=>({id,name,type}))});
          const remembered=learnedCategory(next.description,"expense",categories,transactions);
          next=applyAISuggestion(next,suggestion,categories);
          if(remembered)next.categoryId=remembered.id;
        }catch{setAIStatus("Motor local no disponible; categoría propuesta por reglas.");}
      }
      setReceiptSource(file.name);setMessage("Ticket: "+file.name);setDraft(next);
      setReceiptStatus("Lectura terminada. Verifica el ticket; no se ha guardado ningún movimiento.");
    }catch(e){setReceiptStatus(errorText(e));}
    finally{setReceiptBusy(false);}
  }
  async function saveBatch() {
    if(busy||!batch.length)return;
    setBusy(true);setAnswer("");
    try{
      const time=new Date().toISOString();
      const rows:Transaction[]=batch.map(({draft:d},i)=>{
        if(d.plan||!d.description.trim()||!validDate(d.date)||d.date>localDate()||d.amount===null||!Number.isFinite(d.amount)||d.amount<=0||!d.type||
          !accounts.some(a=>a.active&&a.id===d.accountId)||!categories.some(c=>c.id===d.categoryId&&c.type===d.type)||
          (d.type==="transfer"&&(!accounts.some(a=>a.active&&a.id===d.transferAccountId)||d.transferAccountId===d.accountId)))
          throw new Error("Completa y revisa el movimiento "+(i+1)+".");
        return {id:uid(),date:d.date,description:d.description.trim(),amount:d.type==="income"?money(d.amount):-money(d.amount),type:d.type,
          categoryId:d.categoryId,accountId:d.accountId,source:"manual",reviewed:true,categoryConfirmed:true,excluded:false,createdAt:time,updatedAt:time,
          ...(d.type==="transfer"?{transferAccountId:d.transferAccountId}:{})};
      });
      await saveTransactionEntries(rows);await refresh();
      reply(message,`Guardados ${rows.length} movimientos: ${rows.map(t=>t.description+" "+euro.format(t.amount)).join(" · ")}. Puedes editarlos en Movimientos.`);
      setBatch([]);setMessage("");
    }catch(e){setAnswer(errorText(e));}finally{setBusy(false);}
  }
  async function save() {
    if (!draft || busy) return;
    const d = draft;
    const amount = d.amount;
    if (
      !d.description.trim() ||
      !validDate(d.date) ||
      !amount ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !accounts.some((a) => a.active && a.id === d.accountId) ||
      !categories.some((c) => c.id === d.categoryId && c.type === d.type) ||
      !d.type
    ) {
      setAnswer("Completa los datos de la propuesta antes de guardar.");
      return;
    }
    if (
      d.type === "transfer" &&
      (!accounts.some((a) => a.active && a.id === d.transferAccountId) ||
        d.transferAccountId === d.accountId)
    ) {
      setAnswer("Selecciona dos cuentas distintas.");
      return;
    }
    if (!d.plan && d.date > localDate()) {
      setAnswer("Un movimiento futuro debe registrarse como previsión.");
      return;
    }
    setBusy(true);
    setAnswer("");
    try {
      if (d.plan) {
        const count = d.installmentCount,
          interval = Number(repeat);
        if (
          d.type !== "expense" ||
          !Number.isInteger(count) ||
          count < 1 ||
          count > 120 ||
          !Number.isInteger(interval) ||
          interval < 1 ||
          interval > 12 ||
          (indefinite && count !== 1)
        )
          throw new Error("Introduce una previsión de gasto válida (1–120 cuotas).");
        const totalCents = Math.round(amount * 100);
        if (totalCents < count)
          throw new Error("El importe debe cubrir al menos un céntimo por cuota.");
        const part = Math.floor(totalCents / count);
        const plan: PlannedPayment = {
          id: uid(),
          description: d.description.trim(),
          amount: part / 100,
          finalAmount: (totalCents - part * (count - 1)) / 100,
          firstDate: d.date,
          categoryId: d.categoryId,
          accountId: d.accountId,
          intervalMonths: interval,
          count: indefinite ? null : count,
        };
        await saveSettings({
          ...settings,
          household: {
            ...settings.household,
            planned: [...(settings.household?.planned || []), plan],
          },
        });
        reply(
          message,
          `Previsión guardada: ${d.description}, ${euro.format(plan.amount)} ${indefinite ? "por periodo" : `× ${count} pagos (último ${euro.format(plan.finalAmount!)} )`}. No modifica el saldo hasta registrar los cargos reales.`,
        );
      } else {
        const time = new Date().toISOString();
        const tx: Transaction = {
          id: uid(),
          date: d.date,
          description: d.description.trim(),
          amount: d.type === "income" ? money(amount) : -money(amount),
          type: d.type,
          categoryId: d.categoryId,
          accountId: d.accountId,
          source: receiptSource ? "receipt" : "manual",
          ...(receiptSource ? {sourceFile:receiptSource}:{}),
          reviewed: true,
          categoryConfirmed:true,
          excluded: false,
          createdAt: time,
          updatedAt: time,
          ...(d.type === "transfer" ? { transferAccountId: d.transferAccountId } : {}),
        };
        await saveTransactionEntry(tx);
        reply(
          message,
          `Guardado: ${d.description} · ${euro.format(tx.amount)} · ${accounts.find((a) => a.id === d.accountId)?.name} · ${categories.find((c) => c.id === d.categoryId)?.name}.`,
          tx.id,
        );
      }
      setDraft(null);setReceiptText("");setReceiptStatus("");setReceiptSource("");
      setMessage("");
      await refresh();
    } catch (e) {
      setAnswer(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="household">
      <FinanceAgent {...props} onTicket={()=>{setQuickVisible(true);setTimeout(()=>document.getElementById("quick-register")?.scrollIntoView({behavior:"smooth",block:"start"}),60);}}/>
      <section className="panel quick-register-toggle" id="quick-register"><div><b>Registro rápido y lectura de tickets</b><p>Introduce gastos individuales o fotografías sin conversar con la IA.</p></div><button className="secondary-action" onClick={()=>setQuickVisible(v=>!v)}>{quickVisible?"Ocultar":"Abrir registro rápido"}</button></section>
      {quickVisible&&<section className="panel home-chat">
        {history.length > 0 && (
          <div className="conversation" aria-live="polite">
            {history.map((h, i) => (
              <div key={i} className="conversation-pair">
                <div className="user-bubble">{h.input}</div>
                <div className="assistant-bubble">
                  <Bot size={19} />
                  <div><span>{h.reply}</span>{h.transactionId && <button className="secondary-action assistant-edit" disabled={busy || aiBusy} onClick={()=>editMovement(h.transactionId!)}>Editar movimiento</button>}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        {typeof window !== "undefined" && window.contaPlusLocalAI && (
          <section className="local-ai-controls">
            <label>Motor del asistente
              <select value={engine} disabled={loadingModels || aiBusy || busy || receiptBusy} onChange={(e) => {
                setEngine(e.target.value as "rules" | AIProvider);
                setModels([]); setModel(""); setAIStatus("");
              }}>
                <option value="rules">Reglas · sin IA</option>
                <option value="ollama">Ollama · IA local</option>
                <option value="lmstudio">LM Studio · IA local</option>
              </select>
            </label>
            {engine !== "rules" && <>
              <div className="local-ai-models">
                <button type="button" className="secondary-action" disabled={loadingModels || aiBusy || busy || receiptBusy} onClick={detectModels}>
                  {loadingModels ? "Buscando…" : "Detectar modelos"}
                </button>
                <label>Modelo
                  <select value={model} disabled={loadingModels || aiBusy || busy || !models.length} onChange={e=>setModel(e.target.value)}>
                    <option value="">Selecciona un modelo</option>
                    {models.map(m=><option key={m} value={m}>{m}</option>)}
                  </select>
                </label>
              </div>
              <p className="home-note">Abre {engine === "ollama" ? "Ollama (modo sin nube, puerto 11434)" : "LM Studio (servidor local, puerto 1234)"} con un modelo descargado. Al interpretar, solo se envía el texto de este movimiento y las categorías al motor de tu Mac; no tus extractos ni historial. El motor externo puede conservar registros. Comprueba que funciona sin nube.</p>
              {aiStatus && <p className="notice" role="status">{aiStatus}</p>}
            </>}
          </section>
        )}
        <form
          className="chat-input"
          onSubmit={(e) => {
            e.preventDefault();
            analyze();
          }}
        >
          <label htmlFor="entry-message">Dime qué ha pasado</label>
          <textarea
            id="entry-message"
            rows={3}
            disabled={aiBusy || busy || receiptBusy}
            value={message}
            onChange={(e) => {setMessage(e.target.value);setDraft(null);setBatch([]);setReceiptText("");setReceiptSource("");setReceiptStatus("");}}
            placeholder="85 € en Eroski y 40 € en gasolina, los dos con la VISA"
          />
          <label className="quick-account">Cuenta habitual (opcional)
            <select value={quickAccount} disabled={busy||aiBusy||receiptBusy} onChange={async e=>{const id=e.target.value;const old=quickAccount;setQuickAccount(id);try{await setQuickAccountPreference(id);await refresh();}catch(err){setQuickAccount(old);setAnswer(errorText(err));}}}><option value="">Preguntar en cada registro</option>{accounts.filter(a=>a.active).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>
          </label>
          <div className="home-actions">
            <label className="secondary-action receipt-upload"><Camera size={18}/>{receiptBusy?"Leyendo ticket…":"Foto de ticket"}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||aiBusy||receiptBusy} onChange={e=>{const f=e.target.files?.[0];if(f)void readReceipt(f);e.target.value="";}}/></label>
            <button type="button" className="secondary-action" disabled={aiBusy || busy || receiptBusy} onClick={dictate}>
              <Mic size={18} /> Dictado local
            </button>
            <button type="submit" className="primary" disabled={!message.trim() || busy || aiBusy || receiptBusy}>
              <Send size={17} /> {aiBusy ? "Interpretando…" : "Interpretar"}
            </button>
          </div>
        </form>
        {receiptStatus&&<p role="status" className="notice">{receiptStatus}</p>}
        {receiptText&&<details className="receipt-details"><summary>Ver texto reconocido (OCR)</summary><pre>{receiptText}</pre></details>}
        {batch.length>0&&<BatchEditor entries={batch} accounts={accounts} categories={categories} busy={busy} onChange={setBatch} onSave={()=>void saveBatch()} onCancel={()=>{setBatch([]);setAnswer("");}}/>}
        {!draft && !batch.length && history.length === 0 && (
          <div className="example-chips">
            {[
              "He gastado 85 € en Eroski y 40 € en gasolina",
              "He cobrado 1.500 € de nómina",
              "He comprado una lavadora de 600 € en 6 cuotas",
              "¿Cuánto puedo gastar este mes?",
            ].map((m) => (
              <button key={m} disabled={aiBusy || busy || receiptBusy} onClick={() => analyze(m)}>
                {m}
              </button>
            ))}
          </div>
        )}
        {draft && (
          <div className="draft-box">
            <div className="panel-head">
              <h2>Propuesta · comprueba los datos</h2>
              <button
                className="secondary-action"
                onClick={() => {
                  setDraft(null);setReceiptSource("");setReceiptText("");setReceiptStatus("");
                  setAnswer("");
                }}
              >
                Cancelar
              </button>
            </div>
            {draft.warning && <p className="notice">{draft.warning}</p>}
            <div className="form-grid modern-fields">
              <label className="span-2">
                Concepto
                <input
                  value={draft.description}
                  onChange={(e) => set({ description: e.target.value })}
                />
              </label>
              <label>
                Tipo
                <select
                  value={draft.type}
                  onChange={(e) =>
                    set({ type: e.target.value as TxType, categoryId: "", transferAccountId: "" })
                  }
                >
                  <option value="">Selecciona</option>
                  <option value="expense">Gasto</option>
                  <option value="income">Ingreso</option>
                  <option value="transfer">Transferencia</option>
                </select>
              </label>
              <label>
                {draft.plan ? "Importe total (€)" : "Importe (€)"}
                <input
                  type="number"
                  min=".01"
                  step=".01"
                  value={draft.amount ?? ""}
                  onChange={(e) => set({ amount: e.target.value ? Number(e.target.value) : null })}
                />
              </label>
              <label>
                Cuenta o tarjeta
                <AccountSelect
                  accounts={accounts}
                  value={draft.accountId}
                  onChange={(v) => set({ accountId: v })}
                />
              </label>
              {draft.type === "transfer" && (
                <label>
                  Cuenta destino
                  <AccountSelect
                    accounts={accounts}
                    value={draft.transferAccountId}
                    onChange={(v) => set({ transferAccountId: v })}
                    omit={draft.accountId}
                  />
                </label>
              )}
              <label>
                Categoría
                <CategorySelect
                  categories={categories}
                  type={draft.type}
                  value={draft.categoryId}
                  onChange={(v) => set({ categoryId: v })}
                />
              </label>
              <label>
                {draft.plan ? "Fecha del primer pago" : "Fecha"}
                <input
                  type="date"
                  value={draft.date}
                  onChange={(e) => set({ date: e.target.value })}
                />
              </label>
              {draft.type === "expense" && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.plan}
                    onChange={(e) => set({ plan: e.target.checked })}
                  />{" "}
                  Pago futuro o fraccionado
                </label>
              )}
              {draft.plan && (
                <>
                  <label>
                    Número de pagos
                    <input
                      type="number"
                      min="1"
                      max="120"
                      value={draft.installmentCount}
                      disabled={indefinite}
                      onChange={(e) => set({ installmentCount: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Periodicidad
                    <select value={repeat} onChange={(e) => setRepeat(e.target.value)}>
                      <option value="1">Mensual</option>
                      <option value="2">Bimestral</option>
                      <option value="3">Trimestral</option>
                      <option value="6">Semestral</option>
                      <option value="12">Anual</option>
                    </select>
                  </label>
                  <label className="check span-2">
                    <input
                      type="checkbox"
                      checked={indefinite}
                      onChange={(e) => {
                        setIndefinite(e.target.checked);
                        if (e.target.checked) set({ installmentCount: 1 });
                      }}
                    />{" "}
                    Recurrente sin fecha final
                  </label>
                  <p className="span-2">
                    Cuota aproximada{" "}
                    {euro.format((draft.amount || 0) / Math.max(1, draft.installmentCount))}.
                    Incluye los intereses y comisiones en el importe total si existen.
                  </p>
                </>
              )}
            </div>
            <button className="primary save-draft" onClick={save} disabled={busy}>
              <CheckCircle2 size={18} /> {draft.plan ? "Guardar previsión" : "Confirmar y guardar"}
            </button>
          </div>
        )}
        {answer && (
          <p className="notice" role="status">
            {answer}
          </p>
        )}
      </section>}
      <SpendingCard accounts={accounts} categories={categories} transactions={transactions} settings={settings} onBudget={()=>go("budget")} onReview={openReview}/>
      <PaymentCalendar report={currentOverview.report} accounts={accounts} compact onBudget={()=>go("budget")}/>
      <div className="home-shortcuts">
        {(
          [
            {
              page: "import",
              title: "Importar extractos",
              desc: "PDF, CSV y OCR local",
              Icon: Upload,
            },
            {
              page: "reconcile",
              title: "Conciliar saldo",
              desc: "Localizar diferencias",
              Icon: FileSearch,
            },
            {
              page: "budget",
              title: "Presupuesto y cuotas",
              desc: "Planificar los próximos 12 meses",
              Icon: CalendarDays,
            },
            {
              page: "accounts",
              title: "Mis cuentas",
              desc: "Crear cuentas o tarjetas",
              Icon: Wallet,
            },
          ] as const
        ).map(({ page, title, desc, Icon }) => (
          <button key={page} className="shortcut" onClick={() => go(page)}>
            <Icon size={23} />
            <span>
              <b>{title}</b>
              <small>{desc}</small>
            </span>
          </button>
        ))}
      </div>
      {report.alerts.length + report.recurringAlerts.length > 0 && (
        <section className="panel">
          <h2>Avisos de este mes</h2>
          {report.alerts.map((c) => (
            <p key={c.id} className="notice">
              {c.name}: {euro.format(c.delta)} por encima del presupuesto.
            </p>
          ))}
          {report.recurringAlerts.map((r) => (
            <p key={r.key} className="notice">
              {r.description}: último cargo varió {euro.format(r.difference)} respecto a los
              anteriores.
            </p>
          ))}
        </section>
      )}
      <p className="home-note">
        El asistente funciona por reglas o IA local opcional. Los archivos se leen en tu dispositivo; el motor de IA local recibe solo el texto de clasificación. Verifica los importes y saldos.
      </p>
    </div>
  );
}

export function BudgetPage({
  accounts,
  categories,
  transactions,
  settings,
  month,
  refresh,
}: Props) {
  const report = projectBudget(transactions, categories, settings, month);
  const [income, setIncome] = useState(settings.household?.income?.toString() || "");
  const [complete, setComplete] = useState(settings.household?.confirmedComplete ?? false);
  const [limits, setLimits] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(settings.household?.categories || {}).map(([k, v]) => [k, String(v)]),
    ),
  );
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingPlan,setEditingPlan]=useState<string|null>(null);
  const blankPlan=()=>({
    description: "",
    amount: "",
    accountId: "",
    categoryId: "",
    firstDate: localDate(),
    intervalMonths: "1",
    count: "1",finalAmount:"",
  });
  const [newPlan,setNewPlan]=useState(blankPlan);
  async function update(plans?: PlannedPayment[]) {
    if (busy) return;
    setBusy(true);
    try {
      const base = Object.fromEntries(
        Object.entries(limits)
          .filter(([, v]) => v.trim() !== "")
          .map(([k, v]) => [k, moneyInput(v)]),
      );
      if (
        Object.values(base).some((v) => !Number.isFinite(v) || v < 0) ||
        (income !== "" && (!Number.isFinite(moneyInput(income)) || Number(income) < 0))
      )
        throw new Error("Introduce presupuestos positivos o deja el campo vacío para estimarlo.");
      const household = {
        ...settings.household,
        confirmedComplete: complete,
        categories: base,
        planned: plans ?? settings.household?.planned ?? [],
      };
      if (income.trim() === "") delete household.income;
      else household.income = money(Number(income));
      await saveSettings({ ...settings, household });
      await refresh();
      setMsg("Presupuesto guardado.");return true;
    } catch (e) {
      setMsg(errorText(e));return false;
    } finally {
      setBusy(false);
    }
  }
  const add = async () => {
    const p = newPlan;
    const amount = moneyInput(p.amount),
      interval = Number(p.intervalMonths),
      count = p.count === "" ? null : Number(p.count);
    const finalAmount=p.finalAmount.trim()===""?null:moneyInput(p.finalAmount);
    if (
      !p.description.trim() ||
      !accounts.some((a) => a.id === p.accountId && a.active) ||
      !categories.some((c) => c.id === p.categoryId && c.type === "expense") ||
      !validDate(p.firstDate) ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !Number.isInteger(interval) ||
      interval < 1 ||
      interval > 12 ||
      (count !== null && (!Number.isInteger(count) || count < 1 || count > 120)) ||
      (finalAmount!==null && (count===null || !Number.isFinite(finalAmount) || finalAmount<=0))
    ) {
      setMsg("Completa los datos del pago previsto.");
      return;
    }
    const next:PlannedPayment={id:editingPlan||uid(),description:p.description.trim(),amount:money(amount),accountId:p.accountId,
      categoryId:p.categoryId,firstDate:p.firstDate,intervalMonths:interval,count,...(finalAmount!==null?{finalAmount:money(finalAmount)}:{})};
    const plans=(settings.household?.planned||[]).filter(x=>x.id!==editingPlan);
    if(await update([...plans,next])) {setEditingPlan(null);setNewPlan(blankPlan());}
  };
  const projection = report.forecast;
  const annual = projection.reduce((s, p) => s + p.margin, 0);

  return (
    <div className="household">
      <section className="home-intro">
        <div>
          <h2>Presupuesto y previsión</h2>
          <p>Gastos habituales, pagos futuros y diferencias respecto al presupuesto.</p>
        </div>
        <CalendarDays size={30} />
      </section>
      {!report.meaningful && (
        <p className="notice">
          Importa al menos dos meses anteriores o completa y confirma tu presupuesto. No hay
          información suficiente para estimar el margen.
        </p>
      )}
      <div className="home-kpis">
        <Mini label="Ingresos previstos" value={euro.format(report.income)} />
        <Mini label="Gastos presupuestados" value={euro.format(report.budgetExpense)} />
        <Mini
          label="Margen previsto del mes"
          value={report.meaningful ? euro.format(report.forecastMargin) : "Sin datos"}
          tone={report.meaningful ? reportTone(report.forecastMargin) : ""}
        />
        <Mini
          label="Pagos próximos en 12 meses"
          value={euro.format(projection.reduce((s, p) => s + p.planned, 0))}
        />
      </div>
      <PaymentCalendar report={report} accounts={accounts}/>
      <PurchaseSimulator key={month} report={report} settings={settings}/>
      <section className="panel">
        <h2>Previsión de los próximos 12 meses</h2>
        <p>
          Desde {fmtMonth(month)} · {report.historical.length} meses anteriores con datos. No es el
          saldo de la cuenta; no incluye deudas sin movimientos o previsiones.
        </p>
        <div className="forecast-list">
          {projection.map((p) => (
            <div key={p.month} className="forecast-row">
              <b>{fmtMonth(p.month)}</b>
              <div className="forecast-track">
                <div
                  style={{
                    width:
                      Math.min(100, (p.expense / Math.max(1, p.income, p.expense)) * 100) + "%",
                  }}
                  className={p.margin < 0 ? "overspend" : ""}
                />
              </div>
              <span>Gastos {euro.format(p.expense)}</span>
              <strong className={reportTone(p.margin)}>
                {report.meaningful ? euro.format(p.margin) : "—"}
              </strong>
            </div>
          ))}
        </div>
        <p className="notice">
          Margen estimado acumulado (12 meses):{" "}
          <b>{report.meaningful ? euro.format(annual) : "Sin datos"}</b>. La reserva anual puede
          organizarse con pagos previstos y el objetivo de ahorro.
        </p>
      </section>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Presupuesto mensual por categoría</h2>
            <p>
              La base se estima por mediana de meses con datos. Los pagos identificados se suman
              aparte. Deja vacío para mantener el cálculo automático.
            </p>
          </div>
          <button className="primary" onClick={() => void update()} disabled={busy}>
            Guardar presupuesto
          </button>
        </div>
        <label className="modern-label">
          Ingreso mensual previsto (€)
          <input
            type="number"
            min="0"
            step=".01"
            value={income}
            placeholder={String(report.income)}
            onChange={(e) => setIncome(e.target.value)}
          />
        </label>
        <label className="home-check">
          <input
            type="checkbox"
            checked={complete}
            onChange={(e) => setComplete(e.target.checked)}
          />{" "}
          He revisado los ingresos, gastos habituales, recibos anuales y cuotas de mi presupuesto.
        </label>
        <div className="table-wrap budget-table">
          <table>
            <thead>
              <tr>
                <th>Categoría</th>
                <th>Base editable (€)</th>
                <th>Pagos previstos</th>
                <th>Presupuesto</th>
                <th>Real</th>
                <th>Diferencia</th>
              </tr>
            </thead>
            <tbody>
              {report.monthly.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>
                    <input
                      aria-label={"Base " + c.name}
                      type="number"
                      min="0"
                      step=".01"
                      placeholder={String(c.base)}
                      value={limits[c.id] ?? ""}
                      onChange={(e) => setLimits((x) => ({ ...x, [c.id]: e.target.value }))}
                    />
                  </td>
                  <td>{euro.format(c.plan)}</td>
                  <td>{euro.format(c.budget)}</td>
                  <td>{euro.format(c.actual)}</td>
                  <td className={c.delta > 0 ? "danger-text" : "positive"}>
                    {euro.format(c.delta)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <h2>Gastos recurrentes detectados</h2>
        <p>
          Patrones estimados por comercio, cuenta y frecuencia. Revisa antes de confiar en ellos; el
          gasto siguiente no está garantizado.
        </p>
        {!report.recurring.length ? (
          <p className="empty">Todavía no hay suficientes recibos repetidos.</p>
        ) : (
          report.recurring.map((r) => (
            <div className="home-list-row" key={r.key}>
              <div>
                <b>{r.description}</b>
                <small>
                  {r.count} cargos · cada {r.cadence} mes(es) · próximo estimado{" "}
                  {fmtMonth(r.nextMonth)}
                </small>
              </div>
              <strong>{euro.format(r.amount)}</strong>
              {Math.abs(r.difference) >= Math.max(5, r.amount * 0.15) && (
                <span className="warning-pill">Variación {euro.format(r.difference)}</span>
              )}
            </div>
          ))
        )}
        {report.alerts.length > 0 && (
          <>
            <h3>Desviaciones relevantes</h3>
            {report.alerts.map((c) => (
              <p className="notice" key={c.id}>
                {c.name}: {euro.format(c.delta)} por encima de lo previsto.
              </p>
            ))}
          </>
        )}
        <h3>Balance y recomendaciones de {fmtMonth(month)}</h3>
        <div className="spending-grid">
          <div><small>Ingresos registrados</small><b>{euro.format(report.actualIncome)}</b></div>
          <div><small>Gastos registrados</small><b>{euro.format(report.actualExpense)}</b></div>
          <div><small>Resultado registrado</small><b className={reportTone(report.actualIncome-report.actualExpense)}>{euro.format(report.actualIncome-report.actualExpense)}</b></div>
          <div><small>Objetivo de ahorro</small><b>{euro.format(settings.monthlySavingsTarget)}</b></div>
        </div>
        {report.monthly.filter(c=>!c.essential&&c.actual>0).sort((a,b)=>b.actual-a.actual).slice(0,3).map(c=><p key={c.id} className="home-note">Revisa {c.name}: {euro.format(c.actual)} registrado en gastos no esenciales. Decide qué puedes posponer.</p>)}
        {report.recommendations.length ? (
          report.recommendations.map((r) => (
            <p key={r} className="notice">
              {r}
            </p>
          ))
        ) : (
          <p>
            Sin desviaciones importantes detectadas con los datos disponibles. Confirma los gastos
            pendientes antes de cerrar el mes.
          </p>
        )}
      </section>
      <section className="panel">
        <h2>Pagos futuros y fraccionamientos</h2>
        <p>
          No se registran como movimientos reales. Identifica el mismo concepto, cuenta y categoría
          al contabilizar el cargo para evitar duplicar la previsión.
        </p>
        {(settings.household?.planned || []).map((p) => (
          <div key={p.id} className="home-list-row">
            <div>
              <b>{p.description}</b>
              <small>
                Desde {p.firstDate} · cada {p.intervalMonths} mes(es) · {p.count ?? "sin fin"}{" "}
                pago(s) · {accounts.find((a) => a.id === p.accountId)?.name}
              </small>
              <small>
                {paymentOccurs(p, month) ? "Previsto este mes" : "No previsto este mes"}
              </small>
            </div>
            <strong>{euro.format(p.amount)}</strong>
            <button className="secondary-action" disabled={busy} onClick={()=>{setEditingPlan(p.id);setNewPlan({description:p.description,amount:String(p.amount),accountId:p.accountId,categoryId:p.categoryId,firstDate:p.firstDate,intervalMonths:String(p.intervalMonths),count:p.count===null?"":String(p.count),finalAmount:p.finalAmount===undefined?"":String(p.finalAmount)});document.getElementById("plan-editor")?.scrollIntoView({block:"start"});}}>Editar</button>
            <button
              className="secondary-action"
              disabled={busy}
              onClick={() => {
                if (confirm("¿Eliminar esta previsión? No se borrarán movimientos reales."))
                  void update((settings.household?.planned || []).filter((x) => x.id !== p.id));
              }}
            >
              Eliminar
            </button>
          </div>
        ))}
        <h3 id="plan-editor">{editingPlan?"Editar pago previsto":"Añadir pago previsto"}</h3>
        <div className="form-grid modern-fields">
          <label>
            Concepto
            <input
              value={newPlan.description}
              onChange={(e) => setNewPlan((p) => ({ ...p, description: e.target.value }))}
            />
          </label>
          <label>
            Importe por pago (€)
            <input
              type="number"
              min=".01"
              step=".01"
              value={newPlan.amount}
              onChange={(e) => setNewPlan((p) => ({ ...p, amount: e.target.value }))}
            />
          </label>
          <label>
            Cuenta
            <AccountSelect
              accounts={accounts}
              value={newPlan.accountId}
              onChange={(v) => setNewPlan((p) => ({ ...p, accountId: v }))}
            />
          </label>
          <label>
            Categoría
            <CategorySelect
              categories={categories}
              type="expense"
              value={newPlan.categoryId}
              onChange={(v) => setNewPlan((p) => ({ ...p, categoryId: v }))}
            />
          </label>
          <label>
            Primer pago
            <input
              type="date"
              value={newPlan.firstDate}
              onChange={(e) => setNewPlan((p) => ({ ...p, firstDate: e.target.value }))}
            />
          </label>
          <label>
            Periodicidad
            <select
              value={newPlan.intervalMonths}
              onChange={(e) => setNewPlan((p) => ({ ...p, intervalMonths: e.target.value }))}
            >
              <option value="1">Mensual</option>
              <option value="2">Bimestral</option>
              <option value="3">Trimestral</option>
              <option value="6">Semestral</option>
              <option value="12">Anual</option>
            </select>
          </label>
          <label>
            Número de pagos (vacío = indefinido)
            <input
              type="number"
              min="1"
              max="120"
              value={newPlan.count}
              onChange={(e) => setNewPlan((p) => ({ ...p, count: e.target.value }))}
            />
          </label>
        </div>
        {newPlan.count!==""&&<label className="modern-label">Último pago distinto (opcional, €)<input type="number" min=".01" step=".01" value={newPlan.finalAmount} onChange={e=>setNewPlan(p=>({...p,finalAmount:e.target.value}))}/></label>}
        <button className="primary save-draft" onClick={()=>void add()} disabled={busy}>{editingPlan?"Guardar cambios de previsión":"Añadir previsión"}</button>
        {editingPlan&&<button className="secondary-action" onClick={()=>{setEditingPlan(null);setNewPlan(blankPlan());}}>Cancelar edición</button>}
      </section>
      {msg && (
        <p className="notice" role="status">
          {msg}
        </p>
      )}
    </div>
  );
}

export function ReconcilePage({
  accounts,
  categories,
  transactions,
  settings,
  month,
  refresh,
  prefill,
}: Props & {prefill?:AgentPrefill|undefined}) {
  const first = accounts.find(a=>a.active&&a.id===prefill?.accountId)||accounts.find((a) => a.active);
  const statementMonth=prefill?.month&&/^\d{4}-\d{2}$/.test(prefill.month)?prefill.month:month;
  const [accountId, setAccountId] = useState(first?.id || "");
  const [from, setFrom] = useState(statementMonth + "-01");
  const [to, setTo] = useState(localDate());
  const [opening, setOpening] = useState(
    first ? String(balanceAt(first, transactions, dayBefore(statementMonth + "-01"))) : "",
  );
  const [closing, setClosing] = useState(prefill?.accountId===first?.id&&prefill?.closing!==undefined?String(prefill.closing):"");
  const [rows, setRows] = useState<ImportCandidate[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [verified, setVerified] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [full, setFull] = useState(false);
  const account = accounts.find((a) => a.id === accountId);
  const valid =
    !!account &&
    validDate(from) &&
    validDate(to) &&
    from <= to &&
    to <= localDate() &&
    Number.isFinite(moneyInput(opening)) &&
    Number.isFinite(moneyInput(closing));
  const result = valid
    ? reconcileStatement(accountId, from, to, Number(opening), Number(closing), rows, transactions)
    : null;
  const resetReview = () => {
    setVerified(false);
    setSelected({});
    setFull(false);
  };
  const changeAccount = (id: string) => {
    setAccountId(id);
    setClosing("");
    setRows([]);
    setFile(null);
    resetReview();
    const a = accounts.find((x) => x.id === id);
    setOpening(a && validDate(from) ? String(balanceAt(a, transactions, dayBefore(from))) : "");
  };
  const changeFrom = (d: string) => {
    setFrom(d);
    resetReview();
    if (account && validDate(d)) setOpening(String(balanceAt(account, transactions, dayBefore(d))));
  };
  const load = async (f: File, ocr = false) => {
    if (!accountId) return;
    setBusy(true);
    setStatus("Leyendo extracto en tu dispositivo…");
    setRows([]);
    resetReview();
    setFile(f);
    try {
      const data = /\.csv$/i.test(f.name)
        ? await parseCsv(f, accountId, categories, [])
        : /\.pdf$/i.test(f.name)
          ? parseBankTextDetailed(
              ocr
                ? await ocrPdf(f, (p, msg) => setStatus(msg + " · " + Math.round(p * 100) + "%"))
                : (await extractPdfText(f)).text,
              accountId,
              categories,
              [],
            ).candidates
          : null;
      if (!data) throw new Error("Selecciona PDF o CSV.");
      setRows(data);
      setStatus(
        data.length
          ? `${data.length} filas detectadas. Verifica las fechas, los importes y signos, incluidas las repeticiones.`
          : "No se detectaron movimientos. Prueba OCR local o un CSV.",
      );
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const updateRow = (id: string, patch: Partial<ImportCandidate>) => {
    setRows((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    resetReview();
  };
  const acceptedRows = rows.every(
    (r) =>
      validDate(r.date) &&
      r.description.trim() &&
      Number.isFinite(r.amount) &&
      r.amount !== 0 &&
      categories.some((c) => c.id === r.categoryId && c.type === r.type) &&
      (r.type === "transfer" || (r.type === "income" ? r.amount > 0 : r.amount < 0)),
  );
  const canReview =
    !!result && rows.length > 0 && verified && acceptedRows && result.outOfRange === 0;
  const time = new Date().toISOString();
  const changes: ReconciliationChange[] = canReview
    ? result.matches.flatMap<ReconciliationChange>((m) => {
        if (!selected[m.row.id]) return [];
        const r = m.row;
        if (m.kind === "missing")
          return [
            {
              after: {
                id: r.id,
                date: r.date,
                description: r.description,
                amount: money(r.amount),
                type: r.type,
                categoryId: r.categoryId,
                accountId,
                source: /\.pdf$/i.test(file?.name || "") ? ("pdf" as const) : ("csv" as const),
                ...(file ? { sourceFile: file.name } : {}),
                reviewed: true,
                excluded: false,
                createdAt: time,
                updatedAt: time,
              },
            },
          ];
        if (m.kind === "possible" && m.transaction && !m.transaction.transferPairId) {
          const old = m.transaction;
          const after: Transaction = {
            ...old,
            date: r.date,
            description: r.description,
            amount: money(r.amount),
            type: r.type,
            categoryId: r.type === old.type ? old.categoryId : r.categoryId,
            updatedAt: time,
          };
          if (old.type !== r.type) {
            delete after.transferAccountId;
            delete after.cardAccountId;
          }
          return [{ before: old, after }];
        }
        return [];
      })
    : [];
  if (canReview && full && result.statementDifference === 0)
    for (const t of result.unmatched.filter((t) => selected[t.id] && !t.transferPairId))
      changes.push({ before: t });
  const hypothetical = transactions
    .filter((t) => !changes.some((c) => c.before?.id === t.id))
    .concat(changes.flatMap((c) => (c.after ? [c.after] : [])));
  const afterResult = canReview
    ? reconcileStatement(accountId, from, to, Number(opening), Number(closing), rows, hypothetical)
    : null;
  const openingMatches =
    account &&
    validDate(from) &&
    money(balanceAt(account, transactions, dayBefore(from))) === money(Number(opening));
  const checkpoint = !!(
    afterResult &&
    full &&
    openingMatches &&
    afterResult.difference === 0 &&
    afterResult.statementDifference === 0 &&
    afterResult.matches.every((m) => m.kind === "exact") &&
    afterResult.unmatched.length === 0 &&
    (!account?.reconciledDate || account.reconciledDate <= to)
  );
  const apply = async () => {
    if (!canReview || busy || (!changes.length && !checkpoint)) return;
    if (
      !confirm(
        `¿Confirmas ${changes.length} correcciones seleccionadas${checkpoint ? " y guardar el saldo conciliado" : ""}? Las correcciones quedan en el historial cifrado.`,
      )
    )
      return;
    setBusy(true);
    try {
      await applyReconciliation({
        id: uid(),
        time: new Date().toISOString(),
        accountId,
        from,
        to,
        closing: Number(closing),
        changes,
        ...(checkpoint ? { checkpointAfter: { balance: Number(closing), date: to } } : {}),
      });
      await refresh();
      setStatus(
        checkpoint
          ? "Conciliación guardada: el extracto y la contabilidad cuadran."
          : "Correcciones aplicadas. Todavía quedan diferencias o falta verificar el periodo completo.",
      );
      resetReview();
    } catch (e) {
      setStatus(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="household">
      <section className="home-intro">
        <div>
          <h2>Conciliar con el banco</h2>
          <p>
            Compara los movimientos de un extracto con lo que has contabilizado. El asistente
            localiza diferencias; tú decides qué corregir.
          </p>
        </div>
        <FileSearch size={30} />
      </section>
      <section className="panel">
        <div className="form-grid modern-fields">
          <label className="span-2">
            Cuenta o tarjeta
            <AccountSelect accounts={accounts} value={accountId} onChange={changeAccount} />
          </label>
          <label>
            Primer día del extracto
            <input type="date" value={from} onChange={(e) => changeFrom(e.target.value)} />
          </label>
          <label>
            Último día (fecha del saldo)
            <input
              type="date"
              max={localDate()}
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                resetReview();
              }}
            />
          </label>
          <label>
            Saldo al inicio del periodo (€)
            <input
              type="number"
              step=".01"
              value={opening}
              onChange={(e) => {
                setOpening(e.target.value);
                resetReview();
              }}
            />
          </label>
          <label>
            Saldo real al cierre (€)
            <input
              type="number"
              step=".01"
              placeholder="Indica el saldo del banco"
              value={closing}
              onChange={(e) => {
                setClosing(e.target.value);
                resetReview();
              }}
            />
          </label>
        </div>
        <p>
          Usa saldo contabilizado (no saldo disponible que incluye retenciones) y el mismo signo que
          el extracto. La apertura se propone desde tu contabilidad; comprueba el importe real.
        </p>
        <div className="home-actions">
          <label className={busy ? "file-drop disabled" : "file-drop"}>
            <Upload size={19} /> {file?.name || "Seleccionar extracto PDF o CSV"}
            <input
              type="file"
              accept=".pdf,.csv"
              disabled={busy || !accountId}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void load(f);
              }}
            />
          </label>
          {file && /\.pdf$/i.test(file.name) && (
            <button
              className="secondary-action"
              disabled={busy}
              onClick={() => void load(file, true)}
            >
              OCR local
            </button>
          )}
        </div>
        {status && (
          <p className="notice" role="status">
            {status}
          </p>
        )}
        {!valid && closing !== "" && (
          <p className="notice">Comprueba los saldos y el periodo del extracto.</p>
        )}
      </section>
      {result && (
        <div className="home-kpis">
          <Mini label="Saldo según contabilidad" value={euro.format(result.expected)} />
          <Mini label="Saldo real introducido" value={euro.format(Number(closing))} />
          <Mini
            label="Diferencia real menos contable"
            value={euro.format(result.difference)}
            tone={result.difference === 0 ? "positive" : "danger-text"}
          />
        </div>
      )}
      {rows.length > 0 && (
        <section className="panel">
          <h2>Revisión de la lectura ({rows.length} filas)</h2>
          <p>
            El PDF/OCR puede confundir signos o columnas. No se descartan filas repetidas: podrían
            ser compras distintas. Edita cualquier dato antes de aceptar.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Concepto</th>
                  <th>Importe con signo</th>
                  <th>Categoría</th>
                  <th>Lectura</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <input
                        aria-label="Fecha del extracto"
                        type="date"
                        value={r.date}
                        onChange={(e) => updateRow(r.id, { date: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label="Concepto del extracto"
                        value={r.description}
                        onChange={(e) => updateRow(r.id, { description: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label="Importe del extracto"
                        type="number"
                        step=".01"
                        value={r.amount}
                        onChange={(e) => updateRow(r.id, { amount: Number(e.target.value) })}
                      />
                    </td>
                    <td>
                      <select
                        aria-label="Categoría de extracto"
                        value={r.categoryId}
                        onChange={(e) => {
                          const cat = categories.find((c) => c.id === e.target.value);
                          if (cat) updateRow(r.id, { categoryId: cat.id, type: cat.type });
                        }}
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {r.confidence < 0.8 ? (
                        <span className="warning-pill">Verificar</span>
                      ) : (
                        "Revisar"
                      )}
                      {r.duplicate && <small className="block">Fila repetida</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label className="home-check">
            <input
              type="checkbox"
              checked={verified}
              onChange={(e) => {
                setVerified(e.target.checked);
                setSelected({});
                setFull(false);
              }}
            />{" "}
            He comparado todas las filas, los signos y categorías con el extracto original.
          </label>
          {result && (
            <>
              <p className="notice">
                Saldo calculado con el extracto: <b>{euro.format(result.extracted)}</b> · diferencia
                con saldo real: <b>{euro.format(result.statementDifference)}</b>.{" "}
                {result.outOfRange > 0
                  ? `Hay ${result.outOfRange} filas fuera del periodo seleccionado.`
                  : ""}
              </p>
              {result.statementDifference !== 0 && (
                <p className="notice">
                  El extracto leído no cuadra con los saldos introducidos. Comprueba los importes y
                  movimientos omitidos. No se puede certificar la conciliación completa.
                </p>
              )}
            </>
          )}
          {!acceptedRows && (
            <p className="notice">Hay filas con datos o signos incompatibles con la categoría.</p>
          )}
        </section>
      )}
      {canReview && result && (
        <section className="panel">
          <h2>Diagnóstico</h2>
          <p>
            {result.matches.filter((m) => m.kind === "exact").length} coincidencias exactas ·{" "}
            {result.matches.filter((m) => m.kind !== "exact").length} filas que requieren revisión ·{" "}
            {result.unmatched.length} movimientos contables sin coincidencia.
          </p>
          {!openingMatches && (
            <p className="notice">
              El saldo de apertura introducido no coincide con la contabilidad anterior. Revisa el
              periodo previo antes de guardar un saldo conciliado.
            </p>
          )}
          <label className="home-check">
            <input
              type="checkbox"
              checked={full}
              disabled={result.statementDifference !== 0}
              onChange={(e) => {
                setFull(e.target.checked);
                setSelected({});
              }}
            />{" "}
            Confirmo que es un extracto completo del periodo, sin cargos pendientes ni filas
            omitidas.
          </label>
          {result.matches
            .filter((m) => m.kind !== "exact")
            .map((m) => (
              <div className="reconcile-item" key={m.row.id}>
                <div>
                  <b>
                    {m.row.description} · {euro.format(m.row.amount)}
                  </b>
                  <small>{m.row.date}</small>
                  <span className="warning-pill">
                    {m.kind === "missing"
                      ? "Falta en contabilidad"
                      : m.kind === "possible"
                        ? "Posible error o coincidencia"
                        : "Coincidencia ambigua"}
                  </span>
                  {m.transaction && (
                    <small>
                      Contabilizado: {m.transaction.description} · {m.transaction.date} ·{" "}
                      {euro.format(m.transaction.amount)}
                    </small>
                  )}
                  {m.kind === "ambiguous" && (
                    <small>
                      {m.options.length} posibles movimientos: revísalos manualmente en Movimientos.
                    </small>
                  )}
                </div>
                {(m.kind === "missing" ||
                  (m.kind === "possible" && !m.transaction?.transferPairId)) && (
                  <label className="home-check">
                    <input
                      type="checkbox"
                      checked={!!selected[m.row.id]}
                      onChange={(e) => setSelected((s) => ({ ...s, [m.row.id]: e.target.checked }))}
                    />
                    {m.kind === "missing"
                      ? "Añadir este movimiento"
                      : "Corregir con los datos del extracto"}
                  </label>
                )}
                {m.transaction?.transferPairId && (
                  <small>Transferencia vinculada: revisa ambos lados en Movimientos.</small>
                )}
              </div>
            ))}
          {result.unmatched.map((t) => (
            <div key={t.id} className="reconcile-item">
              <div>
                <b>
                  {t.description} · {euro.format(t.amount)}
                </b>
                <small>
                  {t.date} · Contabilizado, no asociado a una fila del extracto. Puede ser
                  duplicado, fecha distinta o cargo pendiente.
                </small>
              </div>
              {full && !t.transferPairId && (
                <label className="home-check">
                  <input
                    type="checkbox"
                    checked={!!selected[t.id]}
                    onChange={(e) => setSelected((s) => ({ ...s, [t.id]: e.target.checked }))}
                  />{" "}
                  Eliminar solo si es un error confirmado
                </label>
              )}
            </div>
          ))}
          {afterResult && (
            <p className="notice">
              Tras las correcciones elegidas: saldo previsto{" "}
              <b>{euro.format(afterResult.expected)}</b>, diferencia restante{" "}
              <b>{euro.format(afterResult.difference)}</b>.{" "}
              {checkpoint
                ? "Todo cuadra: se puede guardar la conciliación."
                : "No se guardará un saldo conciliado hasta cuadrar el periodo completo."}
            </p>
          )}
          <button
            className="primary save-draft"
            onClick={() => void apply()}
            disabled={busy || (!changes.length && !checkpoint)}
          >
            {checkpoint
              ? "Guardar conciliación verificada"
              : `Aplicar ${changes.length} correcciones`}
          </button>
        </section>
      )}
      <section className="panel">
        <h2>Historial de conciliaciones</h2>
        {!(settings.reconciliationHistory || []).length ? (
          <p>Las correcciones confirmadas se conservan dentro de la caja cifrada.</p>
        ) : (
          (settings.reconciliationHistory || []).map((r, i) => (
            <div className="home-list-row" key={r.id}>
              <div>
                <b>
                  {accounts.find((a) => a.id === r.accountId)?.name || "Cuenta"} · {r.to}
                </b>
                <small>
                  {r.changes.length} correcciones ·{" "}
                  {r.checkpointAfter ? "Saldo conciliado" : "Revisión parcial"}
                </small>
              </div>
              <strong>{euro.format(r.closing)}</strong>
              {i === 0 && (
                <button
                  className="secondary-action"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      !confirm("¿Deshacer las últimas correcciones y restaurar el estado anterior?")
                    )
                      return;
                    setBusy(true);
                    try {
                      await undoReconciliation(r.id);
                      await refresh();
                      setStatus("Conciliación deshecha.");
                      resetReview();
                    } catch (e) {
                      setStatus(errorText(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Undo2 size={16} /> Deshacer
                </button>
              )}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
