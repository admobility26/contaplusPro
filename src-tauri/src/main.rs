//! Minimal Tauri host. The renderer cannot directly open arbitrary files, run shell
//! commands or contact external HTTP endpoints through native privileges.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use contaplus_core::{ai::{self, Downloads, DownloadState, InterpretInput, PlanInput, Provider}, vault::{Opened,Vault},Result};
use serde_json::Value;
use std::sync::{Arc,Mutex};
use tauri::{Manager,State,WebviewWindow,WebviewWindowBuilder,WebviewUrl,AppHandle};
use tauri_plugin_dialog::DialogExt;

struct Native {vault:Arc<Mutex<Vault>>,ai_gate:Arc<Mutex<()>>,downloads:Downloads}
fn ensure(window:&WebviewWindow)->Result<()> {
    if window.label()!="main" {return Err("Ventana no autorizada.".into());}
    let url=window.url().map_err(|_|"Origen no válido.")?;
    if url.scheme()=="tauri"&&url.host_str()==Some("localhost"){return Ok(());}
    if (url.scheme()=="http"||url.scheme()=="https")&&url.host_str()==Some("tauri.localhost"){return Ok(());}
    Err("Origen no autorizado.".into())
}
async fn blocking<T:Send+'static,F:FnOnce()->Result<T>+Send+'static>(f:F)->Result<T>{
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_|"No se pudo completar la operación nativa.".to_string())?
}
async fn vault_op<T:Send+'static,F:FnOnce(&mut Vault)->Result<T>+Send+'static>(window:WebviewWindow,state:State<'_,Native>,f:F)->Result<T>{
    ensure(&window)?;
    let v=state.vault.clone();
    blocking(move||{let mut guard=v.lock().map_err(|_|"Caja local no disponible.")?; f(&mut *guard)}).await
}
#[tauri::command]
async fn vault_exists(window:WebviewWindow,state:State<'_,Native>)->Result<bool>{vault_op(window,state,|v|v.exists()).await}
#[tauri::command]
async fn vault_create(window:WebviewWindow,state:State<'_,Native>,password:String,data:Value)->Result<Opened>{
    vault_op(window,state,move|v|v.create(password,data)).await
}
#[tauri::command]
async fn vault_unlock(window:WebviewWindow,state:State<'_,Native>,password:String)->Result<Opened>{
    vault_op(window,state,move|v|v.unlock(password)).await
}
#[tauri::command]
async fn vault_write(window:WebviewWindow,state:State<'_,Native>,token:String,revision:u64,data:Value)->Result<u64>{
    vault_op(window,state,move|v|v.write(&token,revision,data)).await
}
#[tauri::command]
async fn vault_lock(window:WebviewWindow,state:State<'_,Native>,token:String)->Result<()>{
    vault_op(window,state,move|v|{v.lock(&token);Ok(())}).await
}
#[tauri::command]
async fn vault_export(window:WebviewWindow,state:State<'_,Native>,token:String)->Result<String>{
    vault_op(window,state,move|v|v.export(&token)).await
}
#[tauri::command]
async fn vault_restore(window:WebviewWindow,state:State<'_,Native>,token:String,revision:u64,raw:String,password:String)->Result<Opened>{
    vault_op(window,state,move|v|v.restore(&token,revision,raw,password)).await
}
#[tauri::command]
async fn vault_save_backup(window:WebviewWindow,state:State<'_,Native>,app:AppHandle,token:String)->Result<bool>{
    ensure(&window)?;
    let vault=state.vault.clone();
    blocking(move||{
        let selected=app.dialog().file().set_file_name("ContaPlus_copia_cifrada.json").add_filter("Copia cifrada",&["json"]).blocking_save_file();
        let Some(file)=selected else{return Ok(false);};
        let path=file.into_path().map_err(|_|"Ruta seleccionada no válida.")?;
        let encrypted=vault.lock().map_err(|_|"Caja no disponible.")?.export(&token)?;
        std::fs::write(path,encrypted).map_err(|_|"No se pudo guardar la copia seleccionada.")?;
        Ok(true)
    }).await
}
#[tauri::command]
async fn ai_list_models(window:WebviewWindow,provider:Provider)->Result<Vec<String>>{ensure(&window)?;blocking(move||ai::list_models(provider)).await}
#[tauri::command]
async fn ai_plan(window:WebviewWindow,state:State<'_,Native>,input:PlanInput)->Result<Value>{
    ensure(&window)?;let gate=state.ai_gate.clone();blocking(move||{let _guard=gate.try_lock().map_err(|_|"Ya hay una consulta local en curso.")?;ai::plan(input)}).await
}
#[tauri::command]
async fn ai_interpret(window:WebviewWindow,state:State<'_,Native>,input:InterpretInput)->Result<Value>{
    ensure(&window)?;let gate=state.ai_gate.clone();blocking(move||{let _guard=gate.try_lock().map_err(|_|"Ya hay una consulta local en curso.")?;ai::interpret(input)}).await
}
#[tauri::command]
async fn ai_setup(window:WebviewWindow,action:String)->Result<()>{
    ensure(&window)?;
    blocking(move||{
        // Fixed allowlist, no shell, user click only. No path or URL argument is accepted.
        #[cfg(target_os="macos")]
        {
            let args=match action.as_str(){
              "download-ollama"=>vec!["https://ollama.com/download/mac"],
              "download-lmstudio"=>vec!["https://lmstudio.ai/download"],
              "open-ollama"=>vec!["-a","Ollama"],
              _=>return Err("Acción de configuración no admitida.".into())
            };
            let status=std::process::Command::new("/usr/bin/open").args(args).status().map_err(|_|"No se pudo abrir la opción seleccionada.")?;
            if !status.success(){return Err("No se pudo abrir Ollama. Instálalo desde su web oficial.".into());}
            Ok(())
        }
        #[cfg(not(target_os="macos"))]
        {let _=action;Err("Esta opción está preparada para macOS.".into())}
    }).await
}
#[tauri::command]
fn ai_pull(window:WebviewWindow,state:State<'_,Native>,model:String)->Result<DownloadState>{ensure(&window)?;state.downloads.start(model)}
#[tauri::command]
fn ai_pull_status(window:WebviewWindow,state:State<'_,Native>)->Result<DownloadState>{ensure(&window)?;Ok(state.downloads.status())}
#[tauri::command]
fn ai_cancel_pull(window:WebviewWindow,state:State<'_,Native>)->Result<DownloadState>{ensure(&window)?;Ok(state.downloads.cancel())}

fn main(){
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app,_,_|{
            if let Some(window)=app.get_webview_window("main"){let _=window.show();let _=window.set_focus();}
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app|{
            let directory=app.path().app_data_dir()?;
            let vault=Vault::open(&directory.join("contaplus-vault.sqlite3")).map_err(std::io::Error::other)?;
            app.manage(Native{vault:Arc::new(Mutex::new(vault)),ai_gate:Arc::new(Mutex::new(())),downloads:Downloads::default()});
            let window=WebviewWindowBuilder::new(app,"main",WebviewUrl::App("desktop/index.html".into()))
              .title("ContaPlus Pro · Rust Edition")
              .inner_size(1280.0,900.0).min_inner_size(800.0,600.0)
              .on_navigation(|url|{
                (url.scheme()=="tauri"&&url.host_str()==Some("localhost"))||
                ((url.scheme()=="http"||url.scheme()=="https")&&url.host_str()==Some("tauri.localhost"))
              })
              .on_new_window(|_,_|tauri::webview::NewWindowResponse::Deny);
            window.build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![vault_exists,vault_create,vault_unlock,vault_write,vault_lock,vault_export,vault_restore,vault_save_backup,ai_list_models,ai_plan,ai_interpret,ai_setup,ai_pull,ai_pull_status,ai_cancel_pull])
        .on_window_event(|window,event|{if matches!(event,tauri::WindowEvent::Destroyed){if let Some(state)=window.app_handle().try_state::<Native>(){if let Ok(mut v)=state.vault.lock(){v.lock_all();}}}})
        .run(tauri::generate_context!())
        .expect("Error iniciando ContaPlus Pro Rust");
}
