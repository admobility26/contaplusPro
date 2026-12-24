# ContaPlus Pro Rust Edition 0.7.0 (experimental)

Diseñada para macOS 14.4 o posterior y Apple Silicon (incluido M5). La edición Rust es independiente de la 0.6.0 de Electron. No elimina ni migra sus datos. La primera vez configura una contraseña de 12 caracteres como mínimo.

## Instalar

En GitHub, la rama `rust-edition` incluye un workflow para compilar y firmar localmente el paquete en un runner macOS arm64. Si la ejecución termina correctamente, en Artifacts aparecerá el ZIP con la aplicación. La firma local (ad hoc) no es una notarización de Apple: macOS podría pedir confirmación mediante sus controles habituales.

Si tienes el código fuente, abre `scripts/Construir_ContaPlus_Rust.command` desde Finder. Necesitas las herramientas oficiales de Apple (Command Line Tools), Rust (rustup), Node LTS y Bun. El archivo comprueba dichos requisitos y solicita confirmación antes de descargar dependencias y compilar. El resultado estará en `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/`. No se necesita Electron para ejecutar esta edición.

## Asistente

En el chat selecciona Ollama o LM Studio, ambos opcionales. Ollama debe instalarse por separado. Prueba Qwen3 8B; si notas lentitud, Qwen3 4B. El modo Reglas sigue disponible sin modelo. Solo el modelo local seleccionado recibe los datos necesarios para interpretar la instrucción; no cambia nada sin revisión y confirmación.

Pruebas recomendadas con datos ficticios:
- Crea las cuentas Gastos, Nómina, Laboral y Fondo de inversión.
- Escribe un gasto, ingreso y transferencia. Revisa, confirma y corrige un importe.
- Importa un CSV o PDF inventado y revisa los duplicados. Comprueba también un PDF escaneado.
- Configura el presupuesto y un pago fraccionado; comprueba el calendario de cuotas.
- Concilia un saldo inventado; deshaz una corrección.
- Exporta una copia cifrada, bloquea y vuelve a entrar. Comprueba la restauración.

## Arquitectura

Tauri/WKWebView sustituye Electron/Chromium. La interfaz React y los cálculos deterministas TypeScript se conservan; Rust se utiliza para almacenar y verificar el estado contable, cifrar, gestionar la sesión y conectar con los modelos locales. SQLite contiene una única envoltura cifrada AES-256-GCM (PBKDF2-SHA256, 600 000 iteraciones), no tablas bancarias en texto claro y no SQLCipher. Las escrituras son atómicas y verifican la revisión para evitar sobrescrituras antiguas. El acceso a HTTP nativo está limitado a 127.0.0.1:11434 (Ollama) y 127.0.0.1:1234 (LM Studio), sin redirecciones ni proxy. La descarga de modelos Ollama requiere internet; el análisis con un modelo ya descargado funciona en local. El OCR está empaquetado localmente; su compatibilidad con WKWebView debe comprobarse en un Mac.

Caja independiente: `~/Library/Application Support/com.admobility26.contapluspro.rust/contaplus-vault.sqlite3`. Conserva las copias cifradas fuera de este directorio. La contraseña no se puede recuperar. Bloqueo de sesión al cerrar y tras inactividad en la interfaz.

## Estado

Versión experimental: sigue necesitando pruebas manuales de interfaz, seguridad, importación de extractos y conciliación sobre macOS antes de introducir información bancaria real. Las pruebas automatizadas no son una auditoría de seguridad ni certificación financiera.
