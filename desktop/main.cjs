"use strict";
const { app, BrowserWindow, Menu, protocol, session, powerMonitor, ipcMain, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");

const scheme = "contaplus";
const origin = scheme + "://app";
const root = path.join(__dirname, "renderer");
app.setName("ContaPlus Pro");
const dataDir = path.join(app.getPath("appData"), "ContaPlus Pro Desktop");
fsSync.mkdirSync(dataDir,{recursive:true});
app.setPath("userData",dataDir);
protocol.registerSchemesAsPrivileged([{
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true }
}]);

const mime = {
  ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".mjs":"text/javascript; charset=utf-8",
  ".css":"text/css; charset=utf-8", ".json":"application/json; charset=utf-8",
  ".svg":"image/svg+xml", ".png":"image/png", ".ico":"image/x-icon",
  ".wasm":"application/wasm", ".gz":"application/octet-stream", ".bcmap":"application/octet-stream",
  ".pfb":"application/octet-stream", ".ttf":"font/ttf", ".woff2":"font/woff2",
};
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'";
async function handle(request) {
  try {
    const url = new URL(request.url);
    if(url.protocol !== scheme+":" || url.hostname !== "app" || url.port || url.username || url.password || !["GET","HEAD"].includes(request.method)) return new Response("No permitido",{status:403});
    const pathname = decodeURIComponent(url.pathname);
    if(pathname.includes("\\") || pathname.includes("\0")) return new Response("No permitido",{status:403});
    const relative = pathname === "/" ? "desktop/index.html" : pathname.replace(/^\/+/, "");
    const filename = path.resolve(root, relative);
    if (!filename.startsWith(root+path.sep)) return new Response("No permitido",{status:403});
    // Only the packaged renderer and its immutable offline assets are served.
    if (!(await fs.stat(filename)).isFile()) return new Response("No encontrado",{status:404});
    const data = await fs.readFile(filename);
    return new Response(request.method==="HEAD"?null:data, { headers:{
      "Content-Type": mime[path.extname(filename).toLowerCase()] || "application/octet-stream",
      "Content-Security-Policy":csp, "X-Content-Type-Options":"nosniff", "Cache-Control":"no-store", "Referrer-Policy":"no-referrer"
    }});
  } catch { return new Response("No encontrado",{status:404}); }
}
let window;
const localAI = require("./local-ai.cjs");
function checkSender(event) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== origin+"/desktop/index.html")
    throw new Error("Origen no permitido.");
}
ipcMain.handle("local-ai:list", (event, provider) => {checkSender(event); return localAI.listModels(provider);});
ipcMain.handle("local-ai:interpret", (event, input) => {checkSender(event); return localAI.interpret(input);});
ipcMain.handle("local-ai:plan", (event, input) => {checkSender(event); return localAI.plan(input);});
ipcMain.handle("local-ai:pull", (event, model) => {checkSender(event); return localAI.startPull(model);});
ipcMain.handle("local-ai:pull-status", event => {checkSender(event); return localAI.downloadStatus();});
ipcMain.handle("local-ai:cancel-pull", event => {checkSender(event); return localAI.cancelPull();});
ipcMain.handle("local-ai:setup", async (event, action) => {
  checkSender(event);
  if(action==="download-ollama")return shell.openExternal("https://ollama.com/download/mac");
  if(action==="download-lmstudio")return shell.openExternal("https://lmstudio.ai/download");
  if(action==="open-ollama" && process.platform==="darwin"){
    return new Promise((resolve,reject)=>require("node:child_process").execFile("/usr/bin/open",["-a","Ollama"],{timeout:10000},err=>err?reject(new Error("Ollama no está instalado. Instálalo desde su web oficial.")):resolve()));
  }
  throw new Error("Acción de configuración no admitida.");
});
function showWindow(){
  if(window && !window.isDestroyed()){window.show();window.focus();return;}
  window = new BrowserWindow({
    title: "ContaPlus Pro", width: 1280, height: 900, minWidth: 800, minHeight: 600, backgroundColor:"#080c16",
    show:false, autoHideMenuBar:process.platform!=="darwin",
    webPreferences:{preload:path.join(__dirname,"preload.cjs"),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,devTools:false,webviewTag:false,allowRunningInsecureContent:false,spellcheck:false}
  });
  const contents=window.webContents;
  contents.setWindowOpenHandler(()=>({action:"deny"}));
  contents.on("will-navigate",(event,url)=>{if(url!==origin+"/desktop/index.html")event.preventDefault();});
  contents.on("will-redirect",event=>event.preventDefault());
  contents.on("will-attach-webview",event=>event.preventDefault());
  window.once("ready-to-show",()=>window?.show());
  window.on("closed",()=>{window=null;});
  window.loadURL(origin+"/desktop/index.html").catch(()=>app.quit());
}
function menus(){
  const template = [
    {label:"ContaPlus Pro",submenu:[{role:"about",label:"Acerca de ContaPlus Pro"},{type:"separator"},{role:"hide",label:"Ocultar"},{role:"hideOthers",label:"Ocultar las demás"},{type:"separator"},{role:"quit",label:"Salir"}]},
    {label:"Editar",submenu:[{role:"undo",label:"Deshacer"},{role:"redo",label:"Rehacer"},{type:"separator"},{role:"cut",label:"Cortar"},{role:"copy",label:"Copiar"},{role:"paste",label:"Pegar"},{role:"selectAll",label:"Seleccionar todo"}]},
    {label:"Ventana",submenu:[{role:"minimize",label:"Minimizar"},{role:"togglefullscreen",label:"Pantalla completa"},{role:"close",label:"Cerrar"}]},
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance",()=>showWindow());
  app.whenReady().then(()=>{
    protocol.handle(scheme,handle);
    const ses=session.defaultSession;
    // Deny external connections, including network-backed dictation or telemetry.
    ses.webRequest.onBeforeRequest({urls:["<all_urls>"]},(details,callback)=>callback({cancel:/^(https?|wss?|ftp):/i.test(details.url)}));
    ses.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
    ses.setPermissionCheckHandler(()=>false);
    ses.on("will-download",(_event,item)=> {
      item.setSaveDialogOptions({title:"Guardar archivo de ContaPlus Pro",defaultPath:path.join(app.getPath("downloads"),path.basename(item.getFilename()))});
    });
    const relock=()=>{if(window&&!window.isDestroyed())window.webContents.reload();};
    powerMonitor.on("lock-screen",relock);
    powerMonitor.on("resume",relock);
    menus();
    showWindow();
  });
  app.on("window-all-closed",()=>app.quit());
  app.on("activate",()=>showWindow());
}
