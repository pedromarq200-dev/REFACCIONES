# Control de Notas de Venta

Plataforma web para generar notas de venta de autopartes (con el mismo formato que ya usas), imprimirlas para
firma de recibido, y llevar el control de entregas — accesible desde el celular o cualquier computadora, con
los mismos datos sincronizados en todos los dispositivos.

## Cómo está armado

- **Frontend**: páginas web simples (`index.html`, `style.css`, `app.js`), sin instalación ni build.
- **Base de datos y login**: [Supabase](https://supabase.com) (gratis, sin tarjeta). Ahí viven tus notas,
  compartidas entre todos los dispositivos donde inicies sesión.
- **Hospedaje**: GitHub Pages (gratis), usando este mismo repositorio, para tener una URL fija.

## Paso 1 — Crear tu proyecto en Supabase

1. Entra a https://supabase.com y crea una cuenta gratuita (con tu correo o con GitHub).
2. Crea un nuevo proyecto (elige cualquier nombre y una contraseña de base de datos; guárdala, no la
   necesitarás en el día a día).
3. Espera 1-2 minutos a que el proyecto termine de crearse.
4. En el menú izquierdo ve a **SQL Editor** → **New query**, pega todo el contenido del archivo
   [`schema.sql`](./schema.sql) de este repositorio, y da click en **Run**. Esto crea las tablas de notas y
   la configuración del negocio, con los permisos correctos.
5. Ve a **Settings** → **API**. Copia:
   - **Project URL**
   - **anon public key**
6. Abre el archivo [`config.js`](./config.js) de este repositorio y reemplaza los dos valores de ejemplo con
   los que copiaste. Guarda y sube el cambio (commit + push).
7. Si ya tenías el proyecto configurado desde antes (`schema.sql` ya corrido) y solo necesitas agregar el
   catálogo de Clientes, corre en el mismo SQL Editor el contenido de
   [`schema_clientes.sql`](./schema_clientes.sql) — no hace falta repetir todo `schema.sql`.
8. Para agregar las sucursales por cliente (a dónde puedes entregar a cada uno), corre también
   [`schema_sucursales.sql`](./schema_sucursales.sql).
9. Para que se guarde e imprima junto con la nota la orden de compra original (PDF o foto) cuando
   la importes, corre también [`schema_orden_compra.sql`](./schema_orden_compra.sql).
10. Para poder tomar una foto con la cámara como evidencia de entrega, corre también
    [`schema_evidencia_entrega.sql`](./schema_evidencia_entrega.sql).
11. Para que el folio (NV-0001, NV-0002...) nunca se repita entre dos notas, aunque se guarden casi al
    mismo tiempo desde dispositivos distintos, corre también
    [`schema_folio_secuencial.sql`](./schema_folio_secuencial.sql).
12. Para guardar quién solicitó la nota, corre también [`schema_solicito.sql`](./schema_solicito.sql).
13. Para poder anexar documentos adicionales a una nota (fotos o PDFs, ej. evidencia de una
    modificación), corre también [`schema_documentos_extra.sql`](./schema_documentos_extra.sql).
14. Para poder conciliar pagos (marcar notas como pagadas desde Empresa), corre también
    [`schema_pagado.sql`](./schema_pagado.sql).
15. Para agregar comentarios a una nota (se imprimen en ella), corre también
    [`schema_comentarios.sql`](./schema_comentarios.sql).
16. Para poder cancelar una nota (se queda guardada con su total en $0, con opción de reactivarla
    después), corre también [`schema_cancelacion.sql`](./schema_cancelacion.sql).
17. Para que se avise si el PDF/foto de una orden de compra ya se usó antes en otra nota, corre
    también [`schema_orden_compra_hash.sql`](./schema_orden_compra_hash.sql).
18. Para poder registrar devoluciones parciales de piezas (ver "Devoluciones de piezas" más abajo),
    corre también [`schema_devoluciones.sql`](./schema_devoluciones.sql).
19. Para poder adjuntar una foto de evidencia a una devolución, corre también
    [`schema_evidencia_devolucion.sql`](./schema_evidencia_devolucion.sql).

## Paso 2 — Crear tu usuario (y los de tus empleados, si aplica)

Por seguridad, no hay pantalla pública para "crear cuenta": los usuarios se crean desde el panel de Supabase.

1. En Supabase, ve a **Authentication** → **Users** → **Add user** → **Create new user**.
2. Escribe tu correo y una contraseña. Marca la opción de **Auto Confirm User** (para no tener que confirmar
   por correo).
3. Repite por cada persona que necesite acceso (por ejemplo, un empleado que reciba mercancía).

Con ese correo y contraseña iniciarás sesión en la app, desde el celular o la computadora. Cada nota
de venta queda marcada con el correo de quien la creó (se ve chiquito debajo del folio, en **Notas de
Venta**), para saber quién la hizo.

## Paso 3 — Publicar la app con una URL fija (Netlify)

La app está publicada con **Netlify**, conectado directamente a este repositorio de GitHub: cada vez que se
sube un cambio a la rama `claude/sales-notes-system-urcre3`, Netlify la vuelve a publicar sola, sin hacer
nada manual.

URL actual: **https://jade-florentine-2a193d.netlify.app**

Abre esa URL desde tu celular o computadora — ahí inicias sesión con el usuario que creaste en el paso 2.

Puedes agregar esa URL a la pantalla de inicio de tu celular (desde el navegador: "Agregar a pantalla de
inicio") para que se sienta como una app normal. En iPhone, ese ícono de pantalla de inicio no puede abrir
el diálogo de impresión (es una limitación del propio iPhone, no hay forma de arreglarla con código); si
intentas imprimir desde ahí, la app arma un PDF de la nota y te ofrece compartirlo — desde ese panel para
compartir de iOS puedes elegir "Imprimir" directo (AirPrint), mandarlo por WhatsApp, guardarlo en Archivos,
etc.

## Paso 4 — Respaldo automático a GitHub (opcional)

Aparte del botón "Exportar respaldo (JSON)" de la pestaña Ajustes (que descarga una copia a tu
computadora cuando tú quieras), el archivo [`worker.js`](./worker.js) de este repositorio hace un
respaldo **automático cada hora**, sin que tengas que hacer nada ni tener la app abierta: junta tus
notas, clientes, sucursales y la config del negocio, y sube esa copia a un repositorio de GitHub
aparte — fuera de Supabase, por si algún día hay un problema ahí.

Aparte de los datos, también respalda los **archivos** (fotos y PDFs de órdenes de compra,
evidencias de entrega, documentos adicionales, evidencia de devoluciones): cada hora copia al
mismo repositorio, bajo la carpeta `archivos/`, los que todavía no se hayan respaldado — así no se
vuelve a bajar/subir lo mismo una y otra vez. Si tienes mucho historial acumulado, la primera vez
que se active esto puede tardar varias horas en ponerse al día (nada más copia unos cuantos archivos
nuevos por corrida, para no saturar el Worker); después, en el uso normal, se mantiene al día solo.

Para activarlo:

1. Crea un repositorio nuevo en GitHub, **privado** y vacío, nada más para guardar los respaldos
   (ej. `refacciones-respaldos`) — aparte del de código, para no mezclar datos del negocio con el
   código de la app.
2. Crea un token de acceso: en GitHub, ve a tu foto de perfil → **Settings** → **Developer
   settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
   - **Repository access**: "Only select repositories" y elige el repo que acabas de crear.
   - **Permissions** → **Repository permissions** → **Contents**: "Read and write".
   - Genera el token y copia el valor (empieza con `github_pat_...`) — solo se muestra una vez.
3. Copia la **service_role key** de Supabase: Panel del proyecto → **Settings** → **API** → busca
   el valor bajo "service_role" (⚠️ no el "anon public" que ya usa la app — esta otra llave es muy
   poderosa, nunca debe ir en `config.js` ni en ningún archivo del repositorio).
4. En Cloudflare: **Workers & Pages** → tu Worker (`refacciones`) → **Settings** → **Variables and
   Secrets** → **Add variable**, y agrega estos tres:
   - `SUPABASE_URL` — tipo **Variable** (texto normal, no es secreto): la URL de tu proyecto de
     Supabase, la misma que ya está en [`config.js`](./config.js) (ej.
     `https://xxxxxxxxxxxx.supabase.co`). También está en [`wrangler.jsonc`](./wrangler.jsonc); si
     la cambias aquí, cámbiala ahí también para que no se desincronicen en el próximo deploy.
   - `SUPABASE_SERVICE_ROLE_KEY` — tipo **Secret**, el valor del paso 3.
   - `GITHUB_TOKEN` — tipo **Secret**, el valor del paso 2.
5. Si le pusiste al repositorio de respaldos un nombre distinto a `refacciones-respaldos`, edita
   [`wrangler.jsonc`](./wrangler.jsonc) y cambia el valor de `GITHUB_REPO`.
6. Para confirmar que quedó activo: en Cloudflare, **Workers & Pages** → tu Worker → **Settings**
   → **Triggers**, debe aparecer un Cron Trigger `0 * * * *` (cada hora, en punto). Después de que
   pase la siguiente hora en punto, revisa el repositorio de respaldos en GitHub — debe haber un
   commit nuevo con el archivo `respaldos/notas-venta.json`, y (si ya tenías notas con archivos
   adjuntos) otros commits con archivos nuevos dentro de la carpeta `archivos/`. Si algo falla, los
   detalles del error salen en los *Logs* de ese mismo Worker en Cloudflare.

## Paso 5 — Compartir con tus clientes por Google Sheets (opcional)

Para los clientes con los que manejas un Google Sheet de sus compras, la app lo puede mantener
actualizado sola, cada hora (mismo cron que el respaldo) — así una nota que canceles o devuelvas
se ve reflejada ahí mismo (marcada como "Cancelada", no desaparece sin explicación), en vez de
quedarse con información vieja hasta que alguien la actualice a mano.

Corre primero [`schema_google_sheets.sql`](./schema_google_sheets.sql) en Supabase (agrega el
campo donde se guarda el ID de la hoja de cada cliente). Luego:

1. Ve a [console.cloud.google.com](https://console.cloud.google.com), crea un proyecto (o usa uno
   que ya tengas) — es gratis.
2. **APIs & Services → Library**, busca **"Google Sheets API"** y dale **Enable**.
3. **APIs & Services → Credentials → Create Credentials → Service Account**. Ponle cualquier
   nombre (ej. "refacciones-sync") y termina el asistente (sin necesidad de asignarle ningún rol).
4. Dentro de la cuenta de servicio recién creada → pestaña **Keys → Add Key → Create new key →
   JSON** → se descarga un archivo `.json` a tu computadora. **Esa llave es sensible — no la subas
   a ningún repositorio ni la compartas por fuera de donde la vayas a usar.**
5. En Cloudflare: **Workers & Pages** → tu Worker → **Settings** → **Variables and Secrets** →
   **Add**, y agrega estos dos, ambos como tipo **Secret**:
   - `GOOGLE_SERVICE_ACCOUNT_EMAIL` — el valor de `"client_email"` dentro del `.json` descargado.
   - `GOOGLE_SERVICE_ACCOUNT_KEY` — el valor completo de `"private_key"` (el bloque que empieza
     con `-----BEGIN PRIVATE KEY-----`).
6. Para cada cliente con el que quieras compartir una hoja: en **Clientes → Editar**, pega el link
   (o el ID) de su Google Sheet en el campo **"Google Sheet para compartir con el cliente"**, y
   guarda.
7. En esa misma hoja de Google Sheets, dale **Compartir** y agrega como **Editor** el correo de
   `"client_email"` del paso 4 (algo como
   `refacciones-sync@tu-proyecto.iam.gserviceaccount.com`) — sin este paso, Google no deja
   escribir ahí aunque los secretos estén bien configurados.
8. Después de la siguiente hora en punto, la pestaña "Notas" de esa hoja debe traer el desglose
   actual (una fila por pieza, con folio, fecha, vehículo, descripción, cantidad, precio, importe,
   estatus y si ya se pagó). Si algo falla para algún cliente en particular (ej. no se compartió
   bien la hoja), se ve en los *Logs* del Worker en Cloudflare, y no afecta la actualización de
   los demás clientes ni el respaldo a GitHub.

## Uso del día a día

1. **+ Nueva Nota** — dos formas de llenarla:
   - **Importar desde PDF o foto**: si el cliente te manda la orden de compra en PDF, o solo una foto/imagen
     (como las de Martínez Abarca), dale clic a "📄 Importar datos" y los campos se llenan solos (folio, O/I,
     placas, vehículo y las piezas con su precio). Con PDF también detecta cliente/sucursal y RFC
     automáticamente; con fotos, el reconocimiento de texto (OCR) es menos preciso — sellos, firmas o mala
     calidad de foto pueden hacer que falte algún dato (revísalo siempre antes de guardar, la app te avisa
     cuando viene de una foto para que lo revises con más cuidado). Si el nombre de empresa + sucursal que
     trae el encabezado del PDF (ej. "Auto Plus Universidad") coincide con un cliente y una sucursal ya
     registrados en **Clientes**, se usa la razón social, el RFC y la dirección completa de esa sucursal; si
     no encuentra la sucursal, te avisa para que lo revises a mano. Algunos PDF de Auto Plus son en realidad
     una foto/escaneo de la orden (sin texto real) — en ese caso la app lo detecta sola y lo lee con el mismo
     OCR que usa para fotos; en ese formato, el campo "Ubicacion" del documento (ej. "Equipo 4") indica la
     sucursal: "Equipo 4" se entrega en Santo Domingo, y cualquier otro valor (Equipo 1, "Fuera Taller", etc.)
     se entrega por default en San Nicolás. Si el documento trae un proveedor distinto al nombre del negocio
     (campo "Proveedor" de la orden), no se importa nada y se muestra un aviso de que esa orden no pertenece
     a este negocio.
   - **A mano**, copiando los datos de la orden de compra del cliente:
     - **Cliente / RFC / Domicilio**: al elegir un cliente ya dado de alta en la pestaña **Clientes** (basta
       con empezar a escribir su nombre), se llenan solos el nombre completo (razón social) y el RFC. Si ese
       cliente tiene más de una sucursal registrada, aparece la pregunta de a cuál entregar; al elegirla,
       **Domicilio** se llena con la dirección completa (calle, número, colonia, municipio y código postal)
       y **Entrega** con el nombre corto de la sucursal. Si solo tiene una sucursal, la usa directo sin
       preguntar; si no tiene ninguna registrada, la pregunta ni siquiera aparece y usa el domicilio general
       del cliente.
     - **O/I**: número de orden interna del cliente.
     - **Folio de compra**: folio de la orden de compra (ej. OCUNI-218).
     - **Placas** y **Entrega**: dónde se entrega la mercancía.
     - Por cada pieza: cantidad, descripción (agrega el modelo/año del vehículo) y precio sin IVA. El importe
       con IVA y el total se calculan solos.
2. Al guardar, se prepara la vista de impresión con el mismo formato de tu nota física, lista para que el
   cliente firme de recibido, y aparece un botón rojo abajo, "🖨️ Toca aquí para imprimir" — dale clic ahí
   (en vez de imprimirse solo) para que se abra el diálogo de impresión; en el celular (sobre todo iPhone)
   es necesario este paso extra porque, si no, el navegador bloquea la impresión. Si estás usando la app
   desde el ícono de la pantalla de inicio (no desde Safari), en vez de ese botón aparece uno para compartir
   un PDF de la nota (📤), ya que desde el ícono el iPhone no permite abrir el diálogo de impresión de
   ninguna forma; desde el panel para compartir que se abre, "Imprimir" manda la nota directo a la
   impresora (AirPrint). Si la nota se creó
   importando un PDF o foto de la orden de compra, esa orden se imprime junto con la nota (en una hoja
   aparte, después). Si la orden se importó como foto (ej. Martínez Abarca), se convierte sola a PDF antes
   de guardarla, para que siempre quede como un PDF normal, fácil de ver e imprimir. Esto aplica también al
   reimprimir la nota desde **Notas de Venta** o **Entregas** más adelante. Además, en esas mismas
   pantallas aparece un botón 📎 "Ver orden de compra" (solo si la nota tiene una adjunta) para verla sin
   necesidad de imprimir.
3. **Notas de Venta**: se muestra un resumen por cliente (número de notas, cuántas pendientes y el total).
   Da clic en un cliente para desglosar sus notas y ahí buscar, reimprimir, editar o eliminar cualquiera.
   Si buscas algo (folio, placas, orden de ingreso, etc.) el desglose del cliente correspondiente se abre
   solo. Se actualiza en vivo si otra persona crea o modifica una nota desde otro dispositivo.

   **Devoluciones de piezas** (ícono 🔄, aparte de **Cancelar** 🚫, que anula la nota completa): cuando el
   cliente regresa una o varias piezas sin devolver la nota entera, el ícono 🔄 abre una ventana donde
   marcas cuántas de cada pieza se devuelven (puede ser una cantidad parcial, ej. 2 de las 5 que compró, y
   puedes ir registrando varias devoluciones distintas a lo largo del tiempo para la misma nota). El
   importe de lo devuelto se resta del total de la nota en automático (en Notas de Venta, Empresa, Estado
   de cuenta, etc.), y al registrar una devolución se abre la vista de impresión de un comprobante aparte
   ("Nota de devolución") con las piezas devueltas y un espacio para que el cliente lo firme de recibido —
   igual de fácil de imprimir que la nota original. Desde esa misma ventana puedes ver el historial de
   devoluciones de esa nota, reimprimir cualquiera, adjuntarle una foto de evidencia (📷+, ej. la pieza
   defectuosa) o quitarla (las piezas vuelven a contar en el total). La foto de evidencia no cambia el
   dinero (el total ya baja desde que se registra la devolución) — es nada más para confirmar que la pieza
   sí regresó físicamente, y cada devolución del historial se marca como "Confirmada" (ya tiene foto) o
   "Pendiente de confirmar" (todavía no). Si una nota tiene al menos una devolución registrada, en **Notas
   de Venta** aparece, junto al estatus normal (Entregada/Pendiente), una segunda etiqueta: amarilla
   "Devolución pendiente" si falta confirmar alguna con foto, o verde "Piezas devueltas" cuando ya todas
   tienen su evidencia — para no perder de vista que algo se devolvió aunque la nota siga entregada.
4. **Entregas**: notas pendientes de entrega. El botón **Marcar entregada** es para cuando no hay
   foto (ej. desde una computadora) o quieres registrar también quién recibió y notas a mano.

   Para dejar evidencia con foto, no hace falta buscar la nota primero: arriba, en cualquier
   pantalla, está el botón **📷 Subir evidencia**. Ahí puedes elegir una sola foto o varias de un
   jalón (tomadas en el momento o ya guardadas) — las procesa una por una y avisa cuando termina.
   Por cada foto, la app la empareja sola con la nota correspondiente y la marca como entregada con
   la fecha de hoy, sin tener que encontrarla primero en la lista. Cada nota impresa trae un código
   QR arriba a la derecha (junto a fecha/cliente/RFC) — leerlo es casi instantáneo y muy confiable, así que es
   la primera forma en que la app intenta reconocer la foto; si esa nota se imprimió antes de tener
   QR, o la foto no salió clara, cae de vuelta a leer el folio como texto. Si subiste solo una foto
   y no logra reconocerla, te pide el folio a mano; si subiste varias, las que no pudo reconocer
   quedan listadas al final para volver a subirlas de una en una. Esa foto queda adjunta a esa nota
   para siempre — para verla después, ve a **Notas de Venta**, abre esa nota y da clic al ícono 📷.
5. **Clientes**: catálogo de clientes con sus datos fiscales (razón social, RFC, régimen fiscal, uso CFDI,
   forma y método de pago, domicilio, etc. — los mismos catálogos del SAT). Al guardar un cliente nuevo, el
   formulario se queda abierto para que agregues de una vez sus **sucursales** (a dónde le puedes entregar) —
   esas mismas sucursales son las que se te ofrecen al elegir ese cliente en una nota.
6. **🏢 Empresa**: control visual con el monto de venta (con IVA incluido) por cliente, dividido en
   entregado y pendiente — tarjetas con los totales generales y una gráfica de barras (una por cliente,
   ordenada de mayor a menor). El botón "Ver tabla" cambia a una tabla con los mismos números, por si la
   prefieres.
7. **Ajustes**: exportar un respaldo en JSON, y el nombre del negocio que aparece en las notas impresas
   (se sincroniza para todos).
8. Todos los campos de texto de la nota (cliente, domicilio, placas, descripción de las piezas, etc.) se
   guardan en MAYÚSCULAS automáticamente, aunque la orden de compra del cliente venga en minúsculas.
9. Cuando se publica una mejora nueva, aparece un aviso abajo a la derecha ("Nueva actualización disponible").
   Dale clic para recargar la app y ver los cambios — no es necesario que lo hagas manualmente.

## Cajita para mis papás (página aparte)

En `/cajita/` hay una página aparte, sin relación con las notas de venta, para llevar el control del dinero
que se junta entre hermanos: quién le dio cuánto a quién, la confirmación de quien lo recibió, cuánto guarda
cada quien y lo que se gasta.

- **No pide iniciar sesión**: cualquiera con el link la abre desde el navegador de su celular, sin instalar nada.
  Cada persona se agrega con su nombre y un PIN de 4 números; ese celular la recuerda.
- Solo quien **recibió** el dinero puede confirmarlo, con su PIN. Los gastos se descuentan de la cajita de quien pagó.
- Usa el mismo proyecto de Supabase, en tablas propias (`cajita_personas`, `cajita_movimientos`) que el navegador
  no puede leer ni escribir directo: todo pasa por funciones que revisan el PIN. No toca las tablas de las notas.

Para activarla: corre una vez [`schema_cajita.sql`](./schema_cajita.sql) en Supabase > SQL Editor, y después
[`schema_cajita_mensual.sql`](./schema_cajita_mensual.sql) (gastos automáticos de cada mes, como la entrega a mi
papá de SOME PLUS: $4,598 el día 15 y $4,598 el día 30; se anotan solos cuando alguien abre la página, con la
fecha en que tocaban), y después [`schema_cajita_dolares.sql`](./schema_cajita_dolares.sql) (entregas en dólares:
quien manda anota los dólares con el tipo de cambio del día y quien recibe confirma cuántos pesos llegaron). Por último [`schema_cajita_darse.sql`](./schema_cajita_darse.sql) deja que Nayeli ("Naye") se anote dinero a sí
misma (queda confirmado al momento); para habilitar a alguien más, el mismo archivo trae la línea que hay que correr. Cuando el
cambio esté en la rama que publica Netlify, el link es **https://jade-florentine-2a193d.netlify.app/cajita/**.

El respaldo automático de cada hora (Paso 4) también copia la cajita: sus tablas van a un archivo aparte,
`respaldos/cajita.json`, en el mismo repositorio de respaldos.

Igual que el sistema de notas, la cajita muestra el aviso "Nueva actualización disponible": al publicar un
cambio en `cajita/`, cambia el texto de [`cajita/version.json`](./cajita/version.json).

Ten en cuenta que cualquiera que tenga el link puede **ver** los movimientos (para anotar o confirmar sí se
necesita el PIN), así que compártelo solo con la familia.

## Nota para quien mantenga el código

Cada vez que se publique un cambio, hay que actualizar el valor de `version.json` (cualquier texto distinto
al anterior, por ejemplo la fecha/hora del cambio). Así es como la app detecta que hay una versión nueva y
muestra el aviso de actualización a quienes la tengan abierta.

Al mismo tiempo, hay que actualizar ese mismo texto en el `?v=...` de `style.css` y `app.js` en
`index.html`. Sin eso, el navegador (o Cloudflare) puede seguir sirviendo la versión vieja de esos dos
archivos aunque `version.json` ya haya cambiado y el aviso de actualización haya salido — dando la
impresión de que el cambio nunca se aplicó, aunque sí esté publicado.

Los archivos `qrcode-generator.min.js` (generar el QR del folio) y `jsqr.min.js` (leerlo) están incluidos
directamente en el repositorio en vez de cargarse desde un servicio externo, para no depender de que ese
servicio esté disponible. Son librerías públicas y gratuitas (licencia MIT): [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)
y [jsQR](https://github.com/cozmo/jsQR).

## Seguridad

- Solo quien tenga usuario y contraseña (creados por ti en Supabase) puede ver o modificar las notas.
- El "anon key" en `config.js` es público a propósito (así funciona Supabase); la protección real la dan las
  políticas de la base de datos definidas en `schema.sql`, que exigen haber iniciado sesión.
