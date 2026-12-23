# ContaPlus Pro · Escritorio macOS 0.5.0

## Instalación de la edición para Apple Silicon

1. Descomprime el ZIP en el Mac. Contiene **ContaPlus Pro.app**, una aplicación completa para macOS 13 o posterior con chip Apple (M1–M5 y siguientes compatibles).
2. Arrastra la aplicación a **Aplicaciones**. No requiere Node.js, npm, navegador, cuenta Cloudflare ni conexión a internet para el funcionamiento habitual.
3. Abre la app desde Aplicaciones. Es una compilación de pruebas con firma local ad hoc, sin certificado Developer ID ni notarización de Apple. Si macOS muestra una advertencia, la recomendación es comprobar primero que proviene de una fuente de confianza y verificar la integridad del ZIP. No desactives Gatekeeper ni elimines restricciones globales.
4. Crea una contraseña de al menos 12 caracteres. No hay recuperación remota: guarda una copia cifrada en un lugar seguro y conserva la contraseña.
5. Usa datos ficticios en esta fase. Se ha probado el motor de escritorio en Linux, no se ha ejecutado este binario ARM64 en macOS. El reconocimiento de formatos de extracto reales sigue requiriendo validación.

## Qué incluye

- Asistente conversacional local por reglas y clasificación opcional con Ollama o LM Studio, conectados exclusivamente mediante sus API de loopback.
- Registro de gastos, ingresos, cuentas, tarjetas, transferencias y pagos futuros.
- Conciliación con PDF o CSV, correcciones confirmadas, historial y deshacer.
- Presupuesto y previsión anual, detección de recurrencia y recomendaciones.
- Extracción de texto y OCR local de PDF con modelos en español, fuentes, mapas de caracteres y binarios WASM empaquetados.
- Cifrado AES-256-GCM y exportación/restauración de copias cifradas.
- Privilegios mínimos: protocolo local seguro, aislamiento de contexto y sandbox del renderizador, sin Node.js en la interfaz, bloqueo de navegación externa y permisos, política de contenido restringida a recursos locales.
- Se vuelve a mostrar el bloqueo de contraseña al bloquear el sistema o reanudarlo tras la suspensión. La aplicación impide dos instancias simultáneas.
- Dictado: utiliza el Dictado de macOS desde el teclado tras activar la opción en Ajustes del Sistema. ContaPlus no solicita acceso al micrófono. La configuración y procesamiento del dictado del sistema dependen de macOS.

## Novedades 0.5.0 · asistente práctico

- Escribe varios movimientos separados por punto y coma o saltos de línea, o unidos con «y» si cada importe está expresado en euros. Por ejemplo: «He gastado 85 € en Eroski y 40 € en gasolina, los dos con la VISA». El lote es editable y se confirma atómicamente. Los pagos futuros se registran individualmente. En los lotes se emplean reglas locales y categorías aprendidas; la IA opcional interpreta movimientos individuales.
- La cuenta habitual es opcional, se guarda cifrada y solo se usa como propuesta cuando no se ha mencionado una cuenta.
- Foto de ticket: JPG, PNG o WebP de hasta 15 MB, OCR local; verifica el texto, el total y la fecha. Si hay varios totales o no hay fecha inequívoca, se dejan en blanco. La IA opcional recibe únicamente el concepto de clasificación, no la imagen o el ticket completo.
- El inicio estima el dinero libre hasta fin de mes a partir del efectivo contabilizado, gastos restantes, reserva de ahorro y deuda conocida de tarjetas. Excluye cuentas de ahorro e ingresos futuros. No es una garantía de liquidez.
- Calendario de pagos pendientes e inferidos, simulador de cuotas con primer mes y reserva de ahorro, resumen mensual, edición de previsiones.
- Bandeja de pendientes, selección y reclasificación masiva, y deshacer hasta las últimas 20 modificaciones contables (si no existen conflictos). Los movimientos vinculados se editan juntos. El historial permanece dentro de la caja cifrada y no se modifica el saldo real confirmado de una conciliación.
- Las correcciones confirmadas se reutilizan para nuevos movimientos y extractos por concepto original y tipo; las liquidaciones de tarjeta y transferencias no se reclasifican como gastos automáticamente.

## Edición manual de movimientos

En **Movimientos**, la vista inicial muestra todas las cuentas y todo el histórico, incluidas las cuentas archivadas. Busca por concepto, categoría, cuenta o fecha y pulsa **Editar** (también puedes pulsar el concepto). Tras registrar un movimiento en el asistente puedes abrir directamente su editor. Puedes corregir fecha, importe, concepto, tipo, categoría, cuenta o tarjeta, notas, revisión y datos de cuotas. Se conserva el origen de los extractos importados. Los dos apuntes de las transferencias vinculadas se actualizan juntos; si la edición afecta a un periodo conciliado, se conserva el saldo real confirmado y conviene volver a conciliar. El saldo contable del listado y el presupuesto se recalculan tras guardar.

## IA local opcional (Ollama o LM Studio)

El motor por reglas sigue siendo el predeterminado. No es necesario instalar los dos programas y no se incluye un modelo de varios GB dentro del ZIP.

- LM Studio: instala desde https://lmstudio.ai/, descarga un modelo instruct local (por ejemplo Qwen2.5 7B Instruct GGUF Q4_K_M), cárgalo y en Developer inicia el servidor en el puerto 1234, sin opción de exposición en red. Usa exclusivamente modelos descargados en el Mac, sin conectores remotos.
- Ollama: instala desde https://ollama.com/. Descarga un modelo adecuado, por ejemplo `ollama pull qwen2.5:7b`. Para uso local exclusivo, en `~/.ollama/server.json` establece `"disable_ollama_cloud": true` conservando otros ajustes existentes y reinicia Ollama. Consulta https://docs.ollama.com/faq. La aplicación rechaza modelos anunciados como remotos o cloud, pero la configuración del motor externo depende del usuario.
- En ContaPlus Pro, abre Asistente, selecciona el motor, pulsa Detectar modelos y escoge uno. Escribe un movimiento y pulsa Interpretar. Verifica y confirma la propuesta.

La IA solo recibe el texto que acabas de escribir y los identificadores, nombres y tipos de tus categorías, por HTTP directo a 127.0.0.1. No recibe tu historial, archivos, saldo ni copia cifrada. Los motores externos pueden conservar sus propios registros. Los importes, fechas, cuentas, plazos y operaciones matemáticas siguen bajo las reglas deterministas y tu revisión. La IA propone tipo y categoría, no escribe directamente en la caja ni interpreta extractos; si falla, se utiliza la versión por reglas. La selección de motor se reinicia al salir del asistente.

## Datos y migración

Los datos se guardan en la caja cifrada local de la aplicación, en
`~/Library/Application Support/ContaPlus Pro Desktop/`. Este contenedor es independiente del navegador. La ruta no cambia al reemplazar la aplicación por una nueva versión con el mismo identificador.

Para recuperar la información de la versión web, exporta la copia cifrada de esa versión desde Ajustes y restáurala manualmente desde esta aplicación con la contraseña original. El respaldo sustituye la caja actual: exporta antes una copia si ya contiene datos. Nunca subas extractos ni copias al repositorio.

No hay sincronización automática ni nube. El programa no tiene actualización automática; conserva la carpeta de datos y realiza copias antes de instalar una versión nueva.

## Desarrollo y compilación

Desde el repositorio, con una versión actual de Node.js:

```sh
npm install
npm run typecheck
npm run desktop:build
npm run desktop:package:mac
```

El paquete se genera en `desktop-build/packages/ContaPlus Pro-darwin-arm64/`.
Se fija Electron 45.8.2 y Electron Packager 20.3.1. El build estático reutiliza la misma interfaz y motor financiero sin desplegar el servidor web. Ejecuta las pruebas de lógica con Bun (`bun test`). En un Mac se debe validar el arranque, la firma y los diálogos de selección/descarga antes de distribución real; para distribución general se necesitaría un certificado Developer ID y notarización válidos.

La prueba sintética del motor Electron con protocolo local verificó creación de caja, registro, una previsión de seis cuotas, conciliación CSV/deshacer, PDF con texto, OCR de PDF de imagen, contraseña incorrecta/correcta y contenido cifrado. En el entorno Linux de prueba se omitió el singleton y se auto-confirmó un diálogo únicamente a causa de restricciones del entorno gráfico; el binario Mac conserva singleton y confirmaciones.
