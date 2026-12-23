# Fase 2 · Asistente doméstico local (rama de pruebas)

## Flujo
- **Asistente**: interpreta frases en castellano, propone importe, fecha, cuenta, tipo y categoría. No escribe sin confirmación. Aprende una categoría de movimientos anteriores revisados de concepto coincidente. Si falta cuenta, importe o tipo, requiere selección. Crédito y cuotas son previsiones separadas: no generan cargos ficticios.
- **Presupuesto y cuotas**: estimación por mediana de hasta 12 meses anteriores con datos; ingresos y bases editables. Recibos inferidos por comercio, cuenta, categoría e intervalo, y calendario de gastos explícitos. Las futuras cuotas se calculan con fechas y vencimientos; el último importe absorbe el redondeo en la entrada conversacional. Las previsiones no son saldos, no son promesas y no representan deudas sin datos.
- **Conciliar saldo**: selecciona cuenta, fechas, apertura y saldo real de cierre, importa PDF/CSV (OCR local opcional). Comprueba manualmente los signos y filas. El motor hace coincidencia uno-a-uno, separa posibles, ausentes y ambiguos; no borra automáticamente. Elimina errores únicamente si se confirma extracto completo y se seleccionan individualmente. Las transferencias vinculadas requieren revisión manual. El saldo conciliado solo se guarda si apertura, extracto y contabilidad coinciden, no hay filas sin asociar y se ha confirmado el periodo completo.
- Las correcciones de conciliación y sus valores anteriores se almacenan cifrados. Se puede deshacer la última conciliación si las filas/saldo no han cambiado posteriormente.

## Límites
- El asistente es por reglas, no un modelo lingüístico general. No usa APIs de IA ni recibe instrucciones de documentos. El dictado funciona solo si el navegador dispone de reconocimiento local en español; no recurre a reconocimiento remoto.
- Los presupuestos se basan en meses con datos, no demuestran que los extractos estén completos. Los recibos inferidos pueden dejar de repetirse o cambiar de importe. El margen no es dinero libre garantizado. Revisa los pagos previstos y el resultado del OCR.
- Los cargos agrupados dependen del concepto exacto normalizado. Revisa manualmente descripciones diferentes y posibles coincidencias, especialmente tarjetas y transferencias. El saldo de una tarjeta puede requerir signo negativo según el extracto.
- Las alertas se muestran al abrir la aplicación; no hay notificaciones externas ni sincronización entre dispositivos.
- No se cambia ni se transporta el contenedor IndexedDB anterior. La seguridad y los respaldos continúan en fase de validación; probar únicamente datos ficticios hasta completar las comprobaciones de Safari, recuperación y dependencias.

## Pruebas
- Navegador Chromium con caja ficticia: creación, entrada conversacional, cuotas, importación CSV, corrección, conciliación, deshacer, bloqueo y desbloqueo incorrecto/correcto. Vista móvil comprobada. Safari y contraste de PDF/OCR todavía pendientes.
- Se corrigió la interpretación de fechas ISO en el importador CSV y PDF. Un ingreso manual aislado no habilita la estimación de margen sin confirmar presupuesto completo.
`bun test`, `bun run typecheck`, `bun run build`. Los casos sintéticos incluyen interpretación de importes europeos, clasificación, transferencias, cuotas, pagos periódicos, desviaciones, coincidencia uno-a-uno, filas ambiguas y saldo tras punto conciliado.
