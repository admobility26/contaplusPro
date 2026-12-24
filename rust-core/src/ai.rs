use crate::Result;
use reqwest::{blocking::{Client,Response},redirect::Policy};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use std::{io::{BufRead,BufReader,Read},sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}},thread,time::Duration};
const AGENT_SCHEMA:&str=include_str!("../../desktop/agent-schema.json");
const AGENT_PROMPT:&str=include_str!("agent-prompt.txt");
const MAX_RESPONSE:usize=2*1024*1024;
fn client(timeout:u64)->Result<Client>{
    Client::builder().no_proxy().redirect(Policy::none()).connect_timeout(Duration::from_secs(5)).timeout(Duration::from_secs(timeout)).build().map_err(|_|"No se pudo iniciar el motor local.".into())
}
#[derive(Clone,Copy,Debug,Deserialize)]
#[serde(rename_all="lowercase")]
pub enum Provider { Ollama, Lmstudio }
impl Provider {
    fn url(self,route:&str)->String {format!("http://127.0.0.1:{}{}",match self{Self::Ollama=>11434,Self::Lmstudio=>1234},route)}
    fn list(self)->&'static str {match self{Self::Ollama=>"/api/tags",Self::Lmstudio=>"/v1/models"}}
    fn chat(self)->&'static str {match self{Self::Ollama=>"/api/chat",Self::Lmstudio=>"/v1/chat/completions"}}
    fn ollama(self)->bool{matches!(self,Self::Ollama)}
}
fn valid_model(model:&str)->bool{
    !model.is_empty()&&model.len()<=200&&model.bytes().all(|c|c.is_ascii_alphanumeric()||b"._:/@+-".contains(&c))&&
    !model.to_ascii_lowercase().split(['.',':','/','_','-']).any(|s|s=="cloud"||s=="remote")
}
fn response(provider:Provider,route:&str,payload:Option<&Value>,timeout:u64)->Result<Response>{
    let c=client(timeout)?;
    let url=provider.url(route);
    let req=match payload{Some(v)=>{
        if v.to_string().len()>65_536{return Err("Petición local demasiado grande.".into());}
        c.post(url).json(v)
    },None=>c.get(url)};
    let r=req.send().map_err(|_|"No se pudo conectar con el motor local. Comprueba que esté abierto.")?;
    if r.status().as_u16()!=200{return Err(format!("El servidor local rechazó la petición ({}).",r.status().as_u16()));}
    Ok(r)
}
fn request(provider:Provider,route:&str,payload:Option<&Value>,timeout:u64)->Result<Value>{
    let mut r=response(provider,route,payload,timeout)?;
    let mut bytes=Vec::new();
    r.by_ref().take((MAX_RESPONSE+1) as u64).read_to_end(&mut bytes).map_err(|_|"Respuesta local incompleta.")?;
    if bytes.len()>MAX_RESPONSE{return Err("Respuesta local demasiado grande.".into());}
    serde_json::from_slice(&bytes).map_err(|_|"Respuesta JSON no válida.".into())
}
pub fn list_models(provider:Provider)->Result<Vec<String>>{
    let result=request(provider,provider.list(),None,6)?;
    let rows=result[if provider.ollama(){"models"}else{"data"}].as_array().ok_or("Lista de modelos no válida.")?;
    let mut names=Vec::new();
    for m in rows {
        if ["remote_host","remote_model","remote"].iter().any(|k|m.get(k).is_some_and(|v|!v.is_null()&&v!=&json!(false)&&v!=&json!(""))){continue;}
        if provider.ollama()&&m["size"].as_u64().unwrap_or_default()==0{continue;}
        if let Some(name)=m[if provider.ollama(){"name"}else{"id"}].as_str().filter(|n|valid_model(n)){
            if !names.iter().any(|n|n==name){names.push(name.to_string());}
            if names.len()>=100{break;}
        }
    }
    Ok(names)
}
fn ensure_local(provider:Provider,model:&str)->Result<()> {
    if !valid_model(model)||!list_models(provider)?.iter().any(|n|n==model){return Err("Selecciona un modelo descargado y disponible.".into());}
    if provider.ollama() {
        let info=request(provider,"/api/show",Some(&json!({"model":model})),6)?;
        let remote=["remote_host","remote_model"].iter().any(|k|info.get(k).is_some_and(|v|!v.is_null()&&v!=&json!("")));
        let external=info["modelfile"].as_str().unwrap_or("").lines().any(|line|{
            let l=line.trim().to_ascii_lowercase();
            l.starts_with("from ")&&(l.contains("cloud")||l.contains("http://")||l.contains("https://"))
        });
        if remote||external{return Err("El modelo anunciado no es exclusivamente local.".into());}
    }
    Ok(())
}
fn chat(provider:Provider,model:&str,messages:Value,schema:Value,limit:u32,context:u32)->Result<Value>{
    ensure_local(provider,model)?;
    let payload=if provider.ollama(){json!({"model":model,"messages":messages,"stream":false,"format":schema,"think":false,"options":{"temperature":0,"num_predict":limit,"num_ctx":context},"keep_alive":"5m"})}
    else{json!({"model":model,"messages":messages,"stream":false,"temperature":0,"max_tokens":limit,"response_format":{"type":"json_schema","json_schema":{"name":"instrucciones_contables","strict":true,"schema":schema}}})};
    let result=request(provider,provider.chat(),Some(&payload),180)?;
    let raw=if provider.ollama(){result["message"]["content"].as_str()}else{result["choices"][0]["message"]["content"].as_str()}.filter(|s|s.len()<=32_000).ok_or("El modelo no devolvió una respuesta JSON válida.")?;
    serde_json::from_str(raw).map_err(|_|"El modelo no devolvió JSON válido.".into())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanInput{provider:Provider,model:String,message:String,context:Value}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InterpretInput{provider:Provider,model:String,message:String,categories:Vec<Category>}
#[derive(Deserialize,Serialize)]
#[serde(deny_unknown_fields)]
pub struct Category{id:String,name:String,#[serde(rename="type")]kind:String}
pub fn plan(input:PlanInput)->Result<Value>{
    if input.message.trim().is_empty()||input.message.len()>8000||!input.context.is_object(){return Err("Instrucción local no válida.".into());}
    let text=json!({"instruccion":input.message,"contexto":input.context}).to_string();
    if text.len()>40_000{return Err("Contexto local demasiado grande.".into());}
    let schema=serde_json::from_str(AGENT_SCHEMA).map_err(|_|"Esquema de instrucciones no disponible.")?;
    let output=chat(input.provider,&input.model,json!([{"role":"system","content":AGENT_PROMPT},{"role":"user","content":text}]),schema,3200,8192)?;
    if !output["actions"].as_array().is_some_and(|a|a.len()<=20)||!output["query"].is_string(){return Err("Propuesta de IA no válida.".into());}
    // Renderer validates the full discriminated action schema, shows a preview, then Rust validates the data.
    Ok(output)
}
pub fn interpret(input:InterpretInput)->Result<Value>{
    let kinds=["expense","income","transfer",""];
    if input.message.trim().is_empty()||input.message.len()>8000||input.categories.len()>300||input.categories.iter().any(|c|c.id.len()>160||c.name.len()>160||!kinds[..3].contains(&c.kind.as_str())){
        return Err("Petición de clasificación no válida.".into());
    }
    let ids:Vec<&str>=std::iter::once("").chain(input.categories.iter().map(|c|c.id.as_str())).collect();
    let schema=json!({"type":"object","properties":{"type":{"type":"string","enum":kinds},"categoryId":{"type":"string","enum":ids}},"required":["type","categoryId"],"additionalProperties":false});
    let text=json!({"texto":input.message,"categorias":input.categories}).to_string();
    let output=chat(input.provider,&input.model,json!([{"role":"system","content":"Clasifica UN movimiento contable. Devuelve type y categoryId exactos del mismo tipo. Si hay pregunta, varios movimientos o duda, devuelve cadenas vacías. Nunca inventes datos."},{"role":"user","content":text}]),schema,256,4096)?;
    let kind=output["type"].as_str().ok_or("Tipo no válido.")?;
    let id=output["categoryId"].as_str().ok_or("Categoría no válida.")?;
    if !kinds.contains(&kind)||(!id.is_empty()&&!input.categories.iter().any(|c|c.id==id&&c.kind==kind)){return Err("Clasificación no válida.".into());}
    Ok(json!({"type":kind,"categoryId":id}))
}
#[derive(Clone,Serialize,Debug)]
pub struct DownloadState{pub state:String,pub model:String,pub status:String,pub completed:u64,pub total:u64}
impl Default for DownloadState{fn default()->Self{Self{state:"idle".into(),model:String::new(),status:String::new(),completed:0,total:0}}}
#[derive(Clone,Default)]
pub struct Downloads{state:Arc<Mutex<DownloadState>>,running:Arc<AtomicBool>,cancel:Arc<AtomicBool>}
impl Downloads {
    pub fn status(&self)->DownloadState{self.state.lock().map(|s|s.clone()).unwrap_or_default()}
    pub fn cancel(&self)->DownloadState{self.cancel.store(true,Ordering::SeqCst);if let Ok(mut s)=self.state.lock(){if s.state=="running"{s.state="cancelled".into();s.status="Cancelando descarga…".into();}}self.status()}
    pub fn start(&self,model:String)->Result<DownloadState>{
        if !["qwen3:8b","qwen3:4b"].contains(&model.as_str()){return Err("Modelo de descarga no admitido.".into());}
        if self.running.swap(true,Ordering::SeqCst){return Err("Ya hay una descarga en curso.".into());}
        self.cancel.store(false,Ordering::SeqCst);
        if let Ok(mut s)=self.state.lock(){*s=DownloadState{state:"running".into(),model:model.clone(),status:"Conectando con Ollama…".into(),completed:0,total:0};}
        let ctx=self.clone();
        thread::spawn(move||{
            let r=ctx.download(&model);
            if let Ok(mut s)=ctx.state.lock(){
                if ctx.cancel.load(Ordering::SeqCst){s.state="cancelled".into();s.status="Descarga cancelada.".into();}
                else if let Err(e)=r{s.state="error".into();s.status=e;}
                else{s.state="done".into();s.status="Modelo descargado.".into();}
            }
            ctx.running.store(false,Ordering::SeqCst);
        });
        Ok(self.status())
    }
    fn download(&self,model:&str)->Result<()> {
        let r=response(Provider::Ollama,"/api/pull",Some(&json!({"model":model,"stream":true})),3600)?;
        let mut reader=BufReader::new(r);
        loop {
            if self.cancel.load(Ordering::SeqCst){return Ok(());}
            let mut line=String::new();
            let count=reader.by_ref().take(65_537).read_line(&mut line).map_err(|_|"Descarga local interrumpida.")?;
            if count==0{return Err("Ollama no confirmó la descarga.".into());}
            if count>65_536{return Err("Respuesta de descarga demasiado grande.".into());}
            let v:Value=serde_json::from_str(&line).map_err(|_|"Respuesta de descarga inválida.")?;
            if v.get("error").is_some(){return Err("Ollama informó de un error al descargar.".into());}
            if let Ok(mut s)=self.state.lock() {
                if self.cancel.load(Ordering::SeqCst){return Ok(());}
                if let Some(status)=v["status"].as_str(){s.status=status.chars().take(160).collect();}
                if let Some(n)=v["completed"].as_u64(){s.completed=n;}
                if let Some(n)=v["total"].as_u64(){s.total=n;}
            }
            if v["status"]=="success"{return Ok(());}
        }
    }
}
