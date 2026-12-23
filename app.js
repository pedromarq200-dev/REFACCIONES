// ===================== Cliente de Supabase =====================
let sb = null;
let errorInicioSupabase = null;
try {
  if (!window.supabase) {
    throw new Error("No se pudo cargar la librería de conexión (supabase-js). Revisa tu conexión a internet, desactiva bloqueadores de anuncios/extensiones para este sitio, y recarga la página.");
  }
  if (!SUPABASE_URL || SUPABASE_URL.includes("PEGA_AQUI") || !SUPABASE_ANON_KEY || SUPABASE_ANON_KEY.includes("PEGA_AQUI")) {
    throw new Error("Falta configurar la URL o la clave de Supabase en config.js.");
  }
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
} catch (err) {
  errorInicioSupabase = err.message;
}

// ===================== Reintento de librerías locales (QR) =====================
// qrcode-generator.min.js y jsqr.min.js se cargan como <script> normales, sin red de por medio
// (van incluidos en el repo, no en un CDN) — pero si por lo que sea no cargaron a la primera (una
// conexión lenta, alguna extensión del navegador, etc.), sin este reintento la app se queda sin
// poder generar ni leer el QR de folio por el resto de esa sesión, sin ningún aviso: la nota se
// imprime con el cuadro del QR vacío, como le pasó al usuario con la nota NV-0045.
(function reintentarLibreriasQr() {
  function reintentar(src, yaCargada) {
    if (yaCargada()) return;
    const s = document.createElement("script");
    s.src = src;
    s.onerror = () => console.error(`No se pudo cargar ${src} ni en el segundo intento.`);
    document.head.appendChild(s);
  }
  reintentar("qrcode-generator.min.js", () => !!window.qrcode);
  reintentar("jsqr.min.js", () => !!window.jsQR);
})();

// ===================== Aviso de nueva actualización =====================
(function () {
  let versionCargada = null;
  let avisoMostrado = false;

  async function revisarVersion() {
    if (avisoMostrado) return;
    try {
      const resp = await fetch("version.json?_=" + Date.now(), { cache: "no-store" });
      if (!resp.ok) return;
      const data = await resp.json();
      if (versionCargada === null) {
        versionCargada = data.version;
        return;
      }
      if (data.version !== versionCargada) {
        mostrarAviso();
      }
    } catch {
      // Sin conexión o falla momentánea: se reintenta en el próximo ciclo, sin molestar al usuario.
    }
  }

  function mostrarAviso() {
    avisoMostrado = true;
    const aviso = document.getElementById("avisoActualizacion");
    if (!aviso) return;
    aviso.hidden = false;
    aviso.addEventListener("click", () => location.reload());
  }

  revisarVersion();
  setInterval(revisarVersion, 60000);
})();

let notas = [];
let config = { business_name: "PEDRO DAMIAN MARQUEZ LOZA", nombre_legal: "PEDRO DAMIAN MARQUEZ LOZA" };
let sesionActual = null;

// ===================== Utilidades =====================
function money(n) {
  return "$" + (Number(n) || 0).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
function hoyISO() {
  // toISOString() da la fecha en UTC, no la fecha local — en la tarde/noche en México (UTC-6) el
  // día en UTC ya cambió al de mañana aunque localmente siga siendo hoy. "en-CA" formatea en
  // AAAA-MM-DD (como ISO) pero usando la fecha local del navegador.
  return new Date().toLocaleDateString("en-CA");
}

// ===================== Filtro por mes (Notas de Venta y Empresa) =====================
const NOMBRES_MES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];
// Rellena un <select> de filtro de mes con los meses que de verdad tienen notas (ej. "Septiembre
// 2026"), más reciente primero, conservando la selección actual si ese mes sigue existiendo.
// lista opcional: por default usa todas las notas (como ya hacían los filtros de mes de Notas de
// Venta y Empresa), pero Estado de cuenta le pasa solo las del cliente elegido, para no ofrecer
// meses donde ese cliente no tiene ninguna nota.
function llenarFiltroMes(select, lista) {
  const actual = select.value;
  const meses = [...new Set((lista || notas).map(n => (n.fecha || "").slice(0, 7)).filter(Boolean))]
    .sort()
    .reverse();
  select.innerHTML = `<option value="todos">Todos los meses</option>` +
    meses.map(ym => {
      const [anio, mes] = ym.split("-");
      return `<option value="${ym}">${NOMBRES_MES[Number(mes) - 1]} ${anio}</option>`;
    }).join("");
  select.value = meses.includes(actual) ? actual : "todos";
}
function fechaLegible(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

// Convierte a mayúsculas sin perder la posición del cursor mientras se escribe.
function forzarMayusculas(input) {
  const inicio = input.selectionStart;
  const fin = input.selectionEnd;
  input.value = input.value.toUpperCase();
  if (inicio !== null) input.setSelectionRange(inicio, fin);
}
function totalesDeNota(nota) {
  const ivaPct = Number(nota.ivaPct ?? 16);
  // Una nota cancelada ya no cuenta para nada (listas, Empresa, Conciliar pagos, Estado de
  // cuenta) — se pone en $0 automáticamente sin tocar sus piezas, así que si se reactiva
  // recupera su importe original tal cual estaba.
  if (nota.cancelada) return { subtotal: 0, iva: 0, total: 0, ivaPct };
  const subtotalBruto = nota.items.reduce((acc, it) => acc + (Number(it.cantidad) || 0) * (Number(it.precioSinIva) || 0), 0);
  // Una devolución parcial (piezas que regresó el cliente sin cancelar la nota completa) resta su
  // importe del subtotal, igual en todos lados donde se usa este total (listas, Empresa, estado
  // de cuenta, impresión...) — ver abrirModalDevolucion más abajo.
  const subtotalDevuelto = totalDevueltoDeNota(nota);
  const subtotal = subtotalBruto - subtotalDevuelto;
  const iva = subtotal * (ivaPct / 100);
  const total = subtotal + iva;
  return { subtotal, iva, total, ivaPct };
}
function totalDevueltoDeNota(nota) {
  return (nota.devoluciones || []).reduce((acc, d) =>
    acc + (d.items || []).reduce((a, it) => a + (Number(it.cantidad) || 0) * (Number(it.precioSinIva) || 0), 0), 0);
}

// Convierte una nota de la app (camelCase) al formato de la tabla en Supabase (snake_case).
function notaToRow(nota) {
  return {
    folio_interno: nota.folioInterno,
    fecha: nota.fecha,
    cliente: nota.cliente,
    rfc: nota.rfc,
    domicilio: nota.domicilio,
    oi: nota.oi,
    folio_compra: nota.folioCompra,
    entrega: nota.entrega,
    placas: nota.placas,
    vehiculo: nota.vehiculo,
    solicito: nota.solicito,
    comentarios: nota.comentarios,
    items: nota.items,
    iva_pct: nota.ivaPct,
    estatus: nota.estatus,
    fecha_entrega: nota.fechaEntrega,
    recibio_nombre: nota.recibioNombre,
    observaciones_entrega: nota.observacionesEntrega,
    orden_compra_url: nota.ordenCompraUrl || null,
    orden_compra_tipo: nota.ordenCompraTipo || null,
    orden_compra_hash: nota.ordenCompraHash || null,
    evidencia_entrega_url: nota.evidenciaEntregaUrl || null,
  };
}
// Convierte una fila de Supabase (snake_case) al formato que usa la app (camelCase).
function rowToNota(row) {
  return {
    id: row.id,
    folioInterno: row.folio_interno,
    fecha: row.fecha,
    cliente: row.cliente,
    rfc: row.rfc,
    domicilio: row.domicilio,
    oi: row.oi,
    folioCompra: row.folio_compra,
    entrega: row.entrega,
    placas: row.placas,
    vehiculo: row.vehiculo,
    solicito: row.solicito,
    comentarios: row.comentarios,
    items: row.items || [],
    ivaPct: row.iva_pct,
    estatus: row.estatus,
    fechaEntrega: row.fecha_entrega,
    recibioNombre: row.recibio_nombre,
    observacionesEntrega: row.observaciones_entrega,
    ordenCompraUrl: row.orden_compra_url,
    ordenCompraTipo: row.orden_compra_tipo,
    ordenCompraHash: row.orden_compra_hash,
    evidenciaEntregaUrl: row.evidencia_entrega_url,
    documentosExtra: row.documentos_extra || [],
    devoluciones: row.devoluciones || [],
    pagado: row.pagado || false,
    cancelada: row.cancelada || false,
    motivoCancelacion: row.motivo_cancelacion || "",
    canceladaEn: row.cancelada_en,
    canceladaPor: row.cancelada_por,
    creadoEn: row.creado_en,
    creadoPor: row.creado_por,
  };
}

function mostrarError(msg) {
  alert(msg);
}

// ===================== Sesión / login =====================
const pantallaLogin = document.getElementById("pantallaLogin");
const topbar = document.getElementById("topbar");
const mainEl = document.getElementById("main");
const formLogin = document.getElementById("formLogin");
const loginError = document.getElementById("loginError");
const sesionEmail = document.getElementById("sesionEmail");

// Por ahora, nada más el dueño puede ver la pestaña Empresa (ahí vive Conciliar pagos y las demás
// cifras del negocio) — cualquier otro usuario que inicie sesión ni siquiera la ve en el menú.
const EMAILS_ACCESO_EMPRESA = ["pedro.marq.200@gmail.com"];
function tieneAccesoEmpresa(email) {
  return EMAILS_ACCESO_EMPRESA.includes((email || "").trim().toLowerCase());
}

formLogin.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.hidden = true;
  if (!sb) {
    loginError.textContent = errorInicioSupabase || "No se pudo iniciar la conexión. Recarga la página.";
    loginError.hidden = false;
    return;
  }
  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    loginError.textContent = "No se pudo iniciar sesión: " + error.message;
    loginError.hidden = false;
  }
});

document.getElementById("btnLogout").addEventListener("click", async () => {
  if (!sb) return;
  await sb.auth.signOut();
});

if (sb) {
  sb.auth.onAuthStateChange((_event, session) => {
    sesionActual = session;
    if (session) {
      pantallaLogin.hidden = true;
      topbar.hidden = false;
      mainEl.hidden = false;
      sesionEmail.textContent = session.user.email;
      document.querySelector('.tab-btn[data-tab="empresa"]').hidden = !tieneAccesoEmpresa(session.user.email);
      iniciarApp();
    } else {
      pantallaLogin.hidden = false;
      topbar.hidden = true;
      mainEl.hidden = true;
    }
  });
} else {
  loginError.textContent = errorInicioSupabase;
  loginError.hidden = false;
}

let appIniciada = false;
async function iniciarApp() {
  if (appIniciada) return;
  appIniciada = true;
  await cargarConfig();
  await cargarNotas();
  await cargarClientes();
  await cargarSucursales();
  suscribirCambiosEnVivo();
  limpiarFormulario();
  renderLista();
}

// ===================== Datos: config del negocio =====================
async function cargarConfig() {
  const { data, error } = await sb.from("negocio_config").select("*").eq("id", 1).single();
  if (!error && data) {
    config = data;
    businessNameInput.value = config.business_name;
    // Si nunca se ha guardado un nombre legal aparte (instalaciones de antes de que existiera
    // este campo), se usa el nombre/marca de siempre como valor inicial — así el aviso de
    // "proveedor sospechoso" sigue funcionando igual que antes hasta que se corrija a mano.
    nombreLegalInput.value = config.nombre_legal || config.business_name || "";
  }
}

const businessNameInput = document.getElementById("businessName");
businessNameInput.addEventListener("change", async () => {
  const nombre = businessNameInput.value.trim() || "MI NEGOCIO";
  const { error } = await sb.from("negocio_config").upsert({ id: 1, business_name: nombre });
  if (error) {
    mostrarError("No se pudo guardar el nombre del negocio: " + error.message);
    return;
  }
  config.business_name = nombre;
});

// Nombre legal/personal con el que ya te conocen tus proveedores (ej. el que traen sus órdenes
// de compra en el campo "Proveedor") — a propósito APARTE del nombre/marca de arriba, que es el
// que se ve en notas y documentos. Cambiar la marca (ej. a "CollisionPro") no debe romper el
// aviso de "esta orden no parece ser de tu negocio" al importar un PDF, que sigue comparando
// contra este nombre legal.
const nombreLegalInput = document.getElementById("nombreLegal");
nombreLegalInput.addEventListener("change", async () => {
  const nombre = nombreLegalInput.value.trim();
  const { error } = await sb.from("negocio_config").upsert({ id: 1, nombre_legal: nombre || null });
  if (error) {
    mostrarError("No se pudo guardar el nombre legal: " + error.message);
    return;
  }
  config.nombre_legal = nombre || null;
});

// ===================== Datos: notas =====================
async function cargarNotas() {
  const { data, error } = await sb.from("notas_venta").select("*").order("creado_en", { ascending: false });
  if (error) {
    mostrarError("No se pudieron cargar las notas: " + error.message);
    return;
  }
  notas = (data || []).map(rowToNota);
  renderLista();
  renderEntregas();
}

function suscribirCambiosEnVivo() {
  sb
    .channel("notas_venta_cambios")
    .on("postgres_changes", { event: "*", schema: "public", table: "notas_venta" }, () => {
      cargarNotas();
    })
    .subscribe();
  sb
    .channel("clientes_cambios")
    .on("postgres_changes", { event: "*", schema: "public", table: "clientes" }, () => {
      cargarClientes();
    })
    .subscribe();
  sb
    .channel("sucursales_cambios")
    .on("postgres_changes", { event: "*", schema: "public", table: "sucursales" }, async () => {
      await cargarSucursales();
      const clienteIdAbierto = document.getElementById("clienteId").value;
      if (clienteIdAbierto && !modalCliente.hidden) renderSucursalesDeCliente(clienteIdAbierto);
    })
    .subscribe();
}

// ===================== Navegación de pestañas =====================
const tabs = document.querySelectorAll(".tab-btn");
const panels = {
  lista: document.getElementById("tab-lista"),
  nueva: document.getElementById("tab-nueva"),
  entregas: document.getElementById("tab-entregas"),
  clientes: document.getElementById("tab-clientes"),
  empresa: document.getElementById("tab-empresa"),
  ajustes: document.getElementById("tab-ajustes"),
};
function irATab(nombre) {
  if (nombre === "empresa" && !tieneAccesoEmpresa(sesionActual?.user?.email)) nombre = "lista";
  ocultarVistaImpresion();
  tabs.forEach(b => b.classList.toggle("active", b.dataset.tab === nombre));
  Object.entries(panels).forEach(([key, el]) => { el.hidden = key !== nombre; });
  if (nombre === "lista") renderLista();
  if (nombre === "entregas") renderEntregas();
  if (nombre === "clientes") renderClientes();
  if (nombre === "empresa") renderEmpresa();
}
tabs.forEach(btn => btn.addEventListener("click", () => {
  // Si se entra a "+ Nueva Nota" desde la pestaña (no desde "Editar" una nota existente, que
  // llena el formulario y navega aquí por su cuenta), siempre debe arrancar en blanco — antes se
  // quedaban los datos de lo último que hubiera en el formulario (otra nota editada, o una nota
  // nueva a medio llenar que no se guardó ni se canceló).
  if (btn.dataset.tab === "nueva") limpiarFormulario();
  irATab(btn.dataset.tab);
}));

// ===================== Lista de notas =====================
const listaBody = document.getElementById("listaBody");
const listaVacia = document.getElementById("listaVacia");
const buscarInput = document.getElementById("buscar");
const filtroEstatus = document.getElementById("filtroEstatus");
const filtroMes = document.getElementById("filtroMes");

// Clientes con el desglose de notas abierto (se conserva al volver a renderizar, ej. al llegar
// una actualización en vivo de otro dispositivo).
const clientesExpandidos = new Set();

// Junta los folios de factura de los documentos adicionales de la nota (puede haber más de uno,
// o ninguno) para mostrarlos como una sola columna en la lista.
function folioFacturaDeNota(nota) {
  return (nota.documentosExtra || []).map(d => d.folioFactura).filter(Boolean).join(", ");
}

// Lista normalizada (minúsculas, sin vacíos) de los folios de factura de una nota — a diferencia
// de folioFacturaDeNota() (pensada para mostrarse, ej. "F2713, F2714"), esta es para comparar uno
// por uno contra lo que se pegue en "marcar por lista".
function foliosFacturaNormalizados(nota) {
  return (nota.documentosExtra || []).map(d => (d.folioFactura || "").trim().toLowerCase()).filter(Boolean);
}

// Compara un folio ya normalizado (minúsculas, sin espacios) contra el folio de compra o
// cualquiera de los folios de factura de una nota — usado por "marcar por lista" en Estado de
// cuenta y Conciliar pagos, para que la misma lista pegada pueda traer folios de compra, de
// factura, o una mezcla de ambos.
function etiquetaCoincideFolio(label, folioNorm) {
  if (label.dataset.folioInterno === folioNorm) return true;
  if (label.dataset.folioCompra === folioNorm) return true;
  if (label.dataset.oi === folioNorm) return true;
  return (label.dataset.folioFactura || "").split("|").includes(folioNorm);
}

// Misma comparación que etiquetaCoincideFolio(), pero contra una nota de verdad en vez de un
// <label> ya renderizado — para cuando hace falta buscar también entre notas que Conciliar pagos
// no muestra (las ya pagadas), y así poder avisar "esa ya está pagada" en vez de "no se encontró".
function notaCoincideFolio(nota, folioNorm) {
  if ((nota.folioInterno || "").trim().toLowerCase() === folioNorm) return true;
  if ((nota.folioCompra || "").trim().toLowerCase() === folioNorm) return true;
  if ((nota.oi || "").trim().toLowerCase() === folioNorm) return true;
  return foliosFacturaNormalizados(nota).includes(folioNorm);
}

// Todo lo que se pueda buscar de una nota en los buscadores de Estado de cuenta y Conciliar
// pagos — antes solo encontraban folio/placas/orden de ingreso/folio de compra, pero esas mismas
// pantallas ya traen (o muestran) cliente, RFC, domicilio, a dónde se entregó, vehículo, quién la
// solicitó, folio de factura y la descripción de cada pieza, así que también debe poder buscarse
// por cualquiera de esos datos.
function buscableDeNota(n) {
  return [
    n.folioInterno, n.cliente, n.rfc, n.domicilio, n.oi, n.folioCompra, n.entrega, n.placas,
    n.vehiculo, n.solicito, folioFacturaDeNota(n),
    n.estatus === "entregada" ? "entregada" : "pendiente",
    ...(n.items || []).map(it => it.descripcion),
  ].filter(Boolean).join(" ").toLowerCase();
}

function filaNotaDetalle(nota) {
  const { total } = totalesDeNota(nota);
  const tr = document.createElement("tr");
  tr.className = "fila-nota-detalle" + (nota.cancelada ? " cancelada" : "");
  // El badge de devolución va APARTE del de estatus (no lo reemplaza): una nota entregada con
  // alguna pieza devuelta se ve como "Entregada" + el badge de devolución juntos, para no perder
  // de vista que sigue entregada aunque regresara algo. La devolución en sí resta del total en
  // cuanto se registra (la evidencia no cambia eso) — pero el badge sí distingue si la pieza ya
  // se confirmó de vuelta con foto, o si todavía falta esa confirmación: si al menos una
  // devolución de la nota no tiene foto, se avisa como "pendiente" (toma prioridad, porque es lo
  // que falta revisar); solo cuando TODAS ya tienen foto se ve como "devueltas" sin más.
  const devoluciones = nota.devoluciones || [];
  const hayDevolucionPendiente = devoluciones.some(d => !d.evidenciaUrl);
  const badgeDevolucion = (!nota.cancelada && devoluciones.length)
    ? (hayDevolucionPendiente
        ? ` <span class="badge devolucion" title="${devoluciones.length} devolución(es) registrada(s), falta adjuntar evidencia de alguna">Devolución pendiente</span>`
        : ` <span class="badge devolucion-confirmada" title="${devoluciones.length} devolución(es), todas con evidencia">Piezas devueltas</span>`)
    : "";
  const badge = nota.cancelada
    ? `<span class="badge cancelada" title="${escapeHtml(nota.motivoCancelacion || "")}">Cancelada</span>`
    : `<span class="badge ${nota.estatus}">${nota.estatus === "entregada" ? "Entregada" : "Pendiente"}</span>${badgeDevolucion}`;
  tr.innerHTML = `
    <td>${nota.folioInterno}${nota.creadoPor ? `<br><small class="creador-nota" title="Creó esta nota">${nota.creadoPor.split("@")[0]}</small>` : ""}</td>
    <td>${fechaLegible(nota.fecha)}</td>
    <td>${nota.cliente}</td>
    <td>${nota.oi || ""}</td>
    <td>${nota.placas || ""}</td>
    <td>${nota.vehiculo || ""}</td>
    <td>${nota.entrega || ""}</td>
    <td>${nota.folioCompra || ""}</td>
    <td>${escapeHtml(folioFacturaDeNota(nota))}</td>
    <td>${money(total)}</td>
    <td>${badge}</td>
    <td>
      <button class="btn-icono" title="Imprimir" data-accion="imprimir" data-id="${nota.id}">🖨️</button>
      <button class="btn-icono" title="Editar" data-accion="editar" data-id="${nota.id}">✏️</button>
      ${nota.ordenCompraUrl ? `<button class="btn-icono" title="Ver orden de compra" data-accion="ver-orden-compra" data-id="${nota.id}">📎</button>` : ""}
      ${nota.evidenciaEntregaUrl ? `<button class="btn-icono" title="Ver evidencia de entrega" data-accion="ver-evidencia-entrega" data-id="${nota.id}">📷</button>` : ""}
      <button class="btn-icono" title="Documentos adicionales${nota.documentosExtra?.length ? ` (${nota.documentosExtra.length})` : ""}" data-accion="documentos-extra" data-id="${nota.id}">🗂️</button>
      <button class="btn-icono" title="Exportar Excel para facturación" data-accion="exportar-facturacion" data-id="${nota.id}">🧾</button>
      ${!nota.cancelada ? `<button class="btn-icono" title="Devoluciones${nota.devoluciones?.length ? ` (${nota.devoluciones.length})` : ""}" data-accion="devolucion" data-id="${nota.id}">🔄</button>` : ""}
      ${nota.cancelada
        ? `<button class="btn-icono" title="Reactivar" data-accion="reactivar" data-id="${nota.id}">↩️</button>`
        : `<button class="btn-icono" title="Cancelar" data-accion="cancelar" data-id="${nota.id}">🚫</button>`}
      <button class="btn-icono" title="Eliminar" data-accion="eliminar" data-id="${nota.id}">🗑️</button>
    </td>
  `;
  return tr;
}

function renderLista() {
  llenarFiltroMes(filtroMes);
  const q = (buscarInput.value || "").toLowerCase();
  const est = filtroEstatus.value;
  const mes = filtroMes.value;
  // "Canceladas" es su propio filtro, aparte de pendiente/entregada: una nota cancelada
  // conserva el estatus que tenía antes de cancelarse (no se le toca), así que sin este filtro
  // aparte se seguía colando entre las pendientes o las entregadas según el caso. "Pagadas"/"Sin
  // pagar" es un corte distinto (el campo "pagado", no "estatus") — también deja fuera las
  // canceladas, igual que el resto de los filtros que no son "Todas" o "Canceladas".
  const filtradas = notas
    .filter(n => {
      if (est === "todas") return true;
      if (est === "cancelada") return !!n.cancelada;
      if (est === "pagada") return !!n.pagado && !n.cancelada;
      if (est === "sin-pagar") return !n.pagado && !n.cancelada;
      if (est === "con-devolucion") return !n.cancelada && !!n.devoluciones?.length;
      if (est === "devolucion-pendiente") return !n.cancelada && !!n.devoluciones?.some(d => !d.evidenciaUrl);
      return n.estatus === est && !n.cancelada;
    })
    .filter(n => mes === "todos" || (n.fecha || "").slice(0, 7) === mes)
    .filter(n => {
      if (!q) return true;
      return [n.folioInterno, n.cliente, n.placas, n.vehiculo, n.oi, n.folioCompra, n.entrega, folioFacturaDeNota(n)]
        .join(" ").toLowerCase().includes(q);
    });

  listaBody.innerHTML = "";
  listaVacia.hidden = notas.length !== 0;

  // Resumen por cliente: una fila por cliente con el total de notas, en vez de listarlas todas.
  // Al hacer clic en un cliente se desglosan sus notas.
  const grupos = new Map();
  filtradas.forEach(nota => {
    const clave = nota.cliente || "(Sin cliente)";
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(nota);
  });
  const clientesOrdenados = [...grupos.keys()].sort((a, b) => a.localeCompare(b, "es"));

  clientesOrdenados.forEach(cliente => {
    const notasCliente = grupos.get(cliente);
    const pendientes = notasCliente.filter(n => n.estatus === "pendiente" && !n.cancelada).length;
    // Mientras se busca algo específico, conviene mostrar el desglose directo en vez de tener
    // que hacer clic para encontrarlo.
    const expandido = clientesExpandidos.has(cliente) || !!q;

    const trResumen = document.createElement("tr");
    trResumen.className = "fila-cliente-resumen";
    trResumen.dataset.cliente = cliente;
    trResumen.innerHTML = `
      <td colspan="3">${expandido ? "▼" : "▶"} ${cliente}</td>
      <td colspan="4">${notasCliente.length} nota${notasCliente.length === 1 ? "" : "s"}${pendientes ? ` · ${pendientes} pendiente${pendientes === 1 ? "" : "s"}` : ""}</td>
      <td></td>
      <td></td>
      <td></td>
      <td></td>
      <td></td>
    `;
    listaBody.appendChild(trResumen);

    if (expandido) {
      notasCliente.forEach(nota => listaBody.appendChild(filaNotaDetalle(nota)));
    }
  });
}
buscarInput.addEventListener("input", renderLista);
filtroEstatus.addEventListener("change", renderLista);
filtroMes.addEventListener("change", renderLista);

listaBody.addEventListener("click", async (e) => {
  const filaResumen = e.target.closest("tr.fila-cliente-resumen");
  if (filaResumen) {
    const cliente = filaResumen.dataset.cliente;
    if (clientesExpandidos.has(cliente)) clientesExpandidos.delete(cliente);
    else clientesExpandidos.add(cliente);
    renderLista();
    return;
  }

  const btn = e.target.closest("button[data-accion]");
  if (!btn) return;
  const id = btn.dataset.id;
  const nota = notas.find(n => n.id === id);
  if (!nota) return;
  if (btn.dataset.accion === "imprimir") await imprimirNota(nota);
  if (btn.dataset.accion === "editar") cargarNotaEnFormulario(nota);
  if (btn.dataset.accion === "ver-orden-compra") window.open(nota.ordenCompraUrl, "_blank");
  if (btn.dataset.accion === "ver-evidencia-entrega") window.open(nota.evidenciaEntregaUrl, "_blank");
  if (btn.dataset.accion === "documentos-extra") abrirModalDocumentosExtra(nota);
  if (btn.dataset.accion === "devolucion") abrirModalDevolucion(nota);
  if (btn.dataset.accion === "exportar-facturacion") exportarExcelFacturacion(nota);
  if (btn.dataset.accion === "cancelar") {
    const motivo = prompt(`¿Por qué se cancela la nota ${nota.folioInterno}? (se guarda como motivo de cancelación)`);
    if (motivo === null) return;
    if (!motivo.trim()) { alert("Escribe un motivo para cancelar la nota."); return; }
    const { error } = await sb.from("notas_venta").update({
      cancelada: true,
      motivo_cancelacion: motivo.trim(),
      cancelada_en: new Date().toISOString(),
      cancelada_por: sesionActual?.user?.email || null,
    }).eq("id", id);
    if (error) { mostrarError("No se pudo cancelar: " + error.message); return; }
    await cargarNotas();
  }
  if (btn.dataset.accion === "reactivar") {
    if (!confirm(`¿Reactivar la nota ${nota.folioInterno}? Vuelve a contar en los totales.`)) return;
    const { error } = await sb.from("notas_venta").update({
      cancelada: false,
      motivo_cancelacion: null,
      cancelada_en: null,
      cancelada_por: null,
    }).eq("id", id);
    if (error) { mostrarError("No se pudo reactivar: " + error.message); return; }
    await cargarNotas();
  }
  if (btn.dataset.accion === "eliminar") {
    if (confirm(`¿Eliminar la nota ${nota.folioInterno}? Esta acción no se puede deshacer.`)) {
      const { error } = await sb.from("notas_venta").delete().eq("id", id);
      if (error) { mostrarError("No se pudo eliminar: " + error.message); return; }
      await cargarNotas();
    }
  }
});

// ===================== Documentos adicionales por nota =====================
const modalDocumentosExtra = document.getElementById("modalDocumentosExtra");
const deLista = document.getElementById("deLista");
const deVacio = document.getElementById("deVacio");
const inputDocumentoExtra = document.getElementById("inputDocumentoExtra");
const btnAgregarDocumentoExtra = document.getElementById("btnAgregarDocumentoExtra");
let notaDocumentosExtraId = null;

function renderListaDocumentosExtra(nota) {
  const docs = nota.documentosExtra || [];
  deVacio.hidden = docs.length !== 0;
  // Un documento sin "url" (ej. un folio de factura asignado en bloque desde Estado de cuenta,
  // sin un PDF propio adjunto a esta nota en particular) no tiene a qué enlazar — se muestra
  // como texto plano en vez de un link roto.
  deLista.innerHTML = docs.map((d, i) => `
    <div class="de-item">
      ${d.url
        ? `<a href="${d.url}" target="_blank" rel="noopener">${escapeHtml(d.nombre || `Documento ${i + 1}`)}</a>`
        : `<span class="de-nombre">${escapeHtml(d.nombre || `Documento ${i + 1}`)}</span>`}
      <button type="button" class="de-folio" data-editar-folio="${i}" title="Folio de factura (clic para ${d.folioFactura ? "editar" : "agregar"})">
        ${d.folioFactura ? `Folio: ${escapeHtml(d.folioFactura)}` : "+ folio de factura"}
      </button>
      <span class="de-fecha">${fechaLegible((d.subidoEn || "").slice(0, 10))}</span>
      <button type="button" class="btn-icono" data-quitar="${i}" title="Quitar">✕</button>
    </div>
  `).join("");
}

function abrirModalDocumentosExtra(nota) {
  notaDocumentosExtraId = nota.id;
  renderListaDocumentosExtra(nota);
  modalDocumentosExtra.hidden = false;
  detectarFoliosFacturaPendientes(nota);
}

// Completa en segundo plano (sin bloquear ni avisar nada mientras corre) el folio de factura de
// los PDFs que se anexaron antes de que existiera este campo, bajando cada uno de Storage y
// buscando el mismo patrón que al subir uno nuevo. Si no encuentra nada en alguno, lo deja como
// estaba (se puede escribir a mano con el botón "+ folio de factura").
async function detectarFoliosFacturaPendientes(nota) {
  const docs = nota.documentosExtra || [];
  const pendientes = docs
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => !d.folioFactura && /\.pdf($|\?)/i.test(d.url || d.nombre || ""));
  if (!pendientes.length) return;

  const nuevosDocs = [...docs];
  let huboCambios = false;
  for (const { d, i } of pendientes) {
    const folio = await extraerFolioFacturaDeUrl(d.url);
    if (folio) { nuevosDocs[i] = { ...d, folioFactura: folio }; huboCambios = true; }
  }
  // Si mientras tanto se cerró este modal o se abrió el de otra nota, no se aplica nada — para
  // no pisar lo que esté viendo el usuario ahora con el resultado de una búsqueda de otra nota.
  if (!huboCambios || notaDocumentosExtraId !== nota.id) return;

  const { error } = await sb.from("notas_venta").update({ documentos_extra: nuevosDocs }).eq("id", nota.id);
  if (error) return;
  await cargarNotas();
  const notaActualizada = notas.find(n => n.id === notaDocumentosExtraId);
  if (notaActualizada) renderListaDocumentosExtra(notaActualizada);
}

document.getElementById("btnCerrarDocumentosExtra").addEventListener("click", () => {
  modalDocumentosExtra.hidden = true;
  notaDocumentosExtraId = null;
});

btnAgregarDocumentoExtra.addEventListener("click", () => inputDocumentoExtra.click());

inputDocumentoExtra.addEventListener("change", async () => {
  const archivos = Array.from(inputDocumentoExtra.files || []);
  inputDocumentoExtra.value = "";
  const nota = notas.find(n => n.id === notaDocumentosExtraId);
  if (archivos.length === 0 || !nota) return;

  const textoOriginal = btnAgregarDocumentoExtra.textContent;
  btnAgregarDocumentoExtra.disabled = true;
  const nuevosDocs = [...(nota.documentosExtra || [])];
  const totalNota = totalesDeNota(nota).total;
  let subidos = 0;
  const avisosMonto = [];
  const sinLeerMonto = [];
  for (const file of archivos) {
    btnAgregarDocumentoExtra.textContent = `Subiendo ${file.name}…`;
    const esPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    const folioFactura = esPdf ? await extraerFolioFacturaDePdf(file) : "";
    const montoFactura = esPdf ? await extraerMontoFacturaDePdf(file) : null;
    const resultado = await subirDocumentoExtra(file);
    if (resultado.ok) {
      nuevosDocs.push({ url: resultado.url, nombre: file.name, subidoEn: new Date().toISOString(), folioFactura });
      subidos++;
      if (esPdf) {
        if (montoFactura === null) {
          sinLeerMonto.push(`"${file.name}"`);
        } else if (Math.abs(montoFactura - totalNota) > TOLERANCIA_MONTO_FACTURA) {
          avisosMonto.push(`"${file.name}": factura ${money(montoFactura)} vs. nota ${money(totalNota)}`);
        }
      }
    } else {
      alert(`No se pudo subir "${file.name}": ${resultado.error}`);
    }
  }
  btnAgregarDocumentoExtra.disabled = false;
  btnAgregarDocumentoExtra.textContent = textoOriginal;
  if (subidos === 0) return;

  const { error } = await sb.from("notas_venta").update({ documentos_extra: nuevosDocs }).eq("id", nota.id);
  if (error) { mostrarError("No se pudo guardar el documento: " + error.message); return; }
  await cargarNotas();
  const notaActualizada = notas.find(n => n.id === notaDocumentosExtraId);
  if (notaActualizada) renderListaDocumentosExtra(notaActualizada);
  let mensaje = subidos === 1 ? "Documento guardado correctamente." : `${subidos} documentos guardados correctamente.`;
  if (avisosMonto.length) {
    mensaje += `\n\n⚠️ El monto de la factura no coincide con el total de la nota (${nota.folioInterno}):\n${avisosMonto.join("\n")}`;
  }
  if (sinLeerMonto.length) {
    mensaje += `\n\n⚠️ No se pudo leer el monto de estas facturas (verifícalas a mano contra el total de la nota, ${money(totalNota)}):\n${sinLeerMonto.join("\n")}`;
  }
  alert(mensaje);
});

deLista.addEventListener("click", async (e) => {
  const btnQuitar = e.target.closest("button[data-quitar]");
  const btnFolio = e.target.closest("button[data-editar-folio]");
  if (!btnQuitar && !btnFolio) return;
  const nota = notas.find(n => n.id === notaDocumentosExtraId);
  if (!nota) return;

  if (btnFolio) {
    const idx = Number(btnFolio.dataset.editarFolio);
    const doc = (nota.documentosExtra || [])[idx];
    if (!doc) return;
    const folio = prompt("Folio de factura:", doc.folioFactura || "");
    if (folio === null) return;
    const nuevosDocs = (nota.documentosExtra || []).map((d, i) => i === idx ? { ...d, folioFactura: folio.trim() } : d);
    const { error } = await sb.from("notas_venta").update({ documentos_extra: nuevosDocs }).eq("id", nota.id);
    if (error) { mostrarError("No se pudo guardar el folio: " + error.message); return; }
    await cargarNotas();
    const notaActualizada = notas.find(n => n.id === notaDocumentosExtraId);
    if (notaActualizada) renderListaDocumentosExtra(notaActualizada);
    return;
  }

  if (!confirm("¿Quitar este documento?")) return;
  const idx = Number(btnQuitar.dataset.quitar);
  const nuevosDocs = (nota.documentosExtra || []).filter((_, i) => i !== idx);
  const { error } = await sb.from("notas_venta").update({ documentos_extra: nuevosDocs }).eq("id", nota.id);
  if (error) { mostrarError("No se pudo quitar el documento: " + error.message); return; }
  await cargarNotas();
  const notaActualizada = notas.find(n => n.id === notaDocumentosExtraId);
  if (notaActualizada) renderListaDocumentosExtra(notaActualizada);
  alert("Documento eliminado.");
});

// ===================== Devoluciones parciales por nota =====================
const modalDevolucion = document.getElementById("modalDevolucion");
const devNotaFolio = document.getElementById("devNotaFolio");
const devItemsBody = document.getElementById("devItemsBody");
const devMotivo = document.getElementById("devMotivo");
const devHistorial = document.getElementById("devHistorial");
const devHistorialVacio = document.getElementById("devHistorialVacio");
let notaDevolucionId = null;

// Cuánto de cada pieza (identificada por su posición dentro de nota.items) ya se devolvió en
// devoluciones anteriores de esta misma nota. Se identifica por posición porque las piezas no
// traen un id propio — si la nota se vuelve a editar y se reordenan o borran piezas DESPUÉS de
// haber registrado alguna devolución, este conteo puede quedar desfasado; en la práctica no pasa
// porque ya no se edita una nota una vez que empieza a recibir devoluciones.
function cantidadesYaDevueltas(nota) {
  const totales = (nota.items || []).map(() => 0);
  (nota.devoluciones || []).forEach(d => {
    (d.items || []).forEach(it => {
      if (typeof it.itemIndex === "number" && totales[it.itemIndex] !== undefined) {
        totales[it.itemIndex] += Number(it.cantidad) || 0;
      }
    });
  });
  return totales;
}

function renderHistorialDevoluciones(nota) {
  const devoluciones = nota.devoluciones || [];
  devHistorialVacio.hidden = devoluciones.length > 0;
  devHistorial.innerHTML = devoluciones.map((d, i) => {
    const totalDev = (d.items || []).reduce((acc, it) => acc + (Number(it.cantidad) || 0) * (Number(it.precioSinIva) || 0), 0);
    const resumen = (d.items || []).map(it => `${it.cantidad} × ${escapeHtml(it.descripcion)}`).join(", ");
    const botonEvidencia = d.evidenciaUrl
      ? `<button type="button" class="btn-icono" title="Ver evidencia de la devolución" data-ver-evidencia-dev="${i}">📷</button>`
      : `<button type="button" class="btn-icono" title="Adjuntar evidencia (foto de la pieza devuelta)" data-adjuntar-evidencia-dev="${i}">📷+</button>`;
    // La pieza ya cuenta como devuelta para el total desde que se registra la devolución — la
    // foto no cambia eso, solo confirma que de verdad regresó físicamente. Por eso este badge es
    // nada más informativo (qué falta revisar/confirmar), no afecta ningún cálculo.
    const badgeConfirmacion = d.evidenciaUrl
      ? `<span class="badge devolucion-confirmada">Confirmada</span>`
      : `<span class="badge devolucion">Pendiente de confirmar</span>`;
    return `
      <div class="de-item">
        <span class="de-nombre">${badgeConfirmacion} <strong>${fechaLegible(d.fecha)}</strong> — ${money(totalDev)} — ${resumen}${d.motivo ? ` — ${escapeHtml(d.motivo)}` : ""}</span>
        ${botonEvidencia}
        <button type="button" class="btn-icono" title="Reimprimir" data-reimprimir-dev="${i}">🖨️</button>
        <button type="button" class="btn-icono" title="Quitar" data-quitar-dev="${i}">✕</button>
      </div>
    `;
  }).join("");
}

function abrirModalDevolucion(nota) {
  notaDevolucionId = nota.id;
  devNotaFolio.textContent = nota.folioInterno;
  devMotivo.value = "";
  const yaDevueltas = cantidadesYaDevueltas(nota);
  devItemsBody.innerHTML = (nota.items || []).map((it, i) => {
    const original = Number(it.cantidad) || 0;
    const devuelta = yaDevueltas[i] || 0;
    const disponible = Math.max(0, original - devuelta);
    return `
      <tr data-item-index="${i}">
        <td>${escapeHtml(it.descripcion)}</td>
        <td>${original}</td>
        <td>${devuelta}</td>
        <td>${disponible}</td>
        <td><input type="number" class="dev-cantidad" min="0" max="${disponible}" step="1" value="0" ${disponible === 0 ? "disabled" : ""}></td>
      </tr>
    `;
  }).join("");
  renderHistorialDevoluciones(nota);
  modalDevolucion.hidden = false;
}
document.getElementById("btnCerrarDevolucion").addEventListener("click", () => { modalDevolucion.hidden = true; });

document.getElementById("btnRegistrarDevolucion").addEventListener("click", async () => {
  const nota = notas.find(n => n.id === notaDevolucionId);
  if (!nota) return;
  const motivo = devMotivo.value.trim();
  if (!motivo) { alert("Escribe un motivo para la devolución."); return; }

  const filas = [...devItemsBody.querySelectorAll("tr[data-item-index]")];
  const items = [];
  for (const fila of filas) {
    const idx = Number(fila.dataset.itemIndex);
    const input = fila.querySelector(".dev-cantidad");
    const cantidad = Number(input.value) || 0;
    const disponible = Number(input.max) || 0;
    if (cantidad < 0 || cantidad > disponible) {
      alert(`La cantidad a devolver de "${nota.items[idx].descripcion}" no puede ser mayor a lo disponible (${disponible}).`);
      return;
    }
    if (cantidad > 0) {
      items.push({ itemIndex: idx, descripcion: nota.items[idx].descripcion, precioSinIva: nota.items[idx].precioSinIva, cantidad });
    }
  }
  if (items.length === 0) { alert("Marca al menos una pieza con cantidad a devolver."); return; }

  const nuevaDevolucion = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    fecha: hoyISO(),
    motivo,
    items,
    registradaEn: new Date().toISOString(),
    registradaPor: sesionActual?.user?.email || null,
  };
  const nuevasDevoluciones = [...(nota.devoluciones || []), nuevaDevolucion];

  const { error } = await sb.from("notas_venta").update({ devoluciones: nuevasDevoluciones }).eq("id", nota.id);
  if (error) { mostrarError("No se pudo guardar la devolución: " + error.message); return; }
  await cargarNotas();
  const notaActualizada = notas.find(n => n.id === notaDevolucionId);
  if (!notaActualizada) return;
  modalDevolucion.hidden = true;
  await imprimirDevolucion(notaActualizada, nuevaDevolucion);
});

devHistorial.addEventListener("click", async (e) => {
  const btnReimprimir = e.target.closest("button[data-reimprimir-dev]");
  const btnQuitar = e.target.closest("button[data-quitar-dev]");
  const btnVerEvidencia = e.target.closest("button[data-ver-evidencia-dev]");
  const btnAdjuntarEvidencia = e.target.closest("button[data-adjuntar-evidencia-dev]");
  if (!btnReimprimir && !btnQuitar && !btnVerEvidencia && !btnAdjuntarEvidencia) return;
  const nota = notas.find(n => n.id === notaDevolucionId);
  if (!nota) return;

  if (btnReimprimir) {
    const dev = (nota.devoluciones || [])[Number(btnReimprimir.dataset.reimprimirDev)];
    if (dev) await imprimirDevolucion(nota, dev);
    return;
  }

  if (btnVerEvidencia) {
    const dev = (nota.devoluciones || [])[Number(btnVerEvidencia.dataset.verEvidenciaDev)];
    if (dev?.evidenciaUrl) window.open(dev.evidenciaUrl, "_blank");
    return;
  }

  if (btnAdjuntarEvidencia) {
    devolucionEvidenciaIdx = Number(btnAdjuntarEvidencia.dataset.adjuntarEvidenciaDev);
    inputEvidenciaDevolucion.click();
    return;
  }

  if (!confirm("¿Quitar esta devolución? Las piezas vuelven a contar en el total de la nota.")) return;
  const idx = Number(btnQuitar.dataset.quitarDev);
  const nuevasDevoluciones = (nota.devoluciones || []).filter((_, i) => i !== idx);
  const { error } = await sb.from("notas_venta").update({ devoluciones: nuevasDevoluciones }).eq("id", nota.id);
  if (error) { mostrarError("No se pudo quitar la devolución: " + error.message); return; }
  await cargarNotas();
  const notaActualizada = notas.find(n => n.id === notaDevolucionId);
  if (notaActualizada) abrirModalDevolucion(notaActualizada);
});

// Foto de evidencia de una devolución en particular (ej. la pieza defectuosa que regresó el
// cliente) — se adjunta aparte, después de registrar la devolución, igual que el folio de
// factura de Documentos adicionales se puede completar después de subir el documento.
const inputEvidenciaDevolucion = document.getElementById("inputEvidenciaDevolucion");
let devolucionEvidenciaIdx = null;
inputEvidenciaDevolucion.addEventListener("change", async () => {
  const file = inputEvidenciaDevolucion.files?.[0];
  inputEvidenciaDevolucion.value = "";
  const nota = notas.find(n => n.id === notaDevolucionId);
  if (!file || !nota || devolucionEvidenciaIdx === null) return;

  const resultado = await subirEvidenciaDevolucion(file);
  if (!resultado.ok) { alert("No se pudo subir la evidencia: " + resultado.error); return; }

  const nuevasDevoluciones = (nota.devoluciones || []).map((d, i) =>
    i === devolucionEvidenciaIdx ? { ...d, evidenciaUrl: resultado.url } : d);
  const { error } = await sb.from("notas_venta").update({ devoluciones: nuevasDevoluciones }).eq("id", nota.id);
  if (error) { mostrarError("No se pudo guardar la evidencia: " + error.message); return; }
  await cargarNotas();
  const notaActualizada = notas.find(n => n.id === notaDevolucionId);
  if (notaActualizada) renderHistorialDevoluciones(notaActualizada);
});

// ===================== Formulario Nueva/Editar Nota =====================
const formNota = document.getElementById("formNota");
const itemsBody = document.getElementById("itemsBody");
const formTitulo = document.getElementById("formTitulo");
const subtotalTxt = document.getElementById("subtotalTxt");
const ivaTxt = document.getElementById("ivaTxt");
const totalTxt = document.getElementById("totalTxt");
const ivaPctInput = document.getElementById("ivaPct");

function filaItemVacia(item = { cantidad: 1, descripcion: "", precioSinIva: "" }) {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="number" min="0" step="1" class="it-cant" value="${item.cantidad}"></td>
    <td><input type="text" class="it-desc" value="${item.descripcion}" placeholder="Ej. FASCIA DELANTERA GROOVE 22-23"></td>
    <td><div class="input-money"><span class="prefijo">$</span><input type="number" min="0" step="0.01" class="it-precio" value="${item.precioSinIva}"></div></td>
    <td class="it-importe">$0.00</td>
    <td><button type="button" class="btn-icono" data-accion="quitar-item">✕</button></td>
  `;
  itemsBody.appendChild(tr);
  recalcularTotales();
}

function recalcularTotales() {
  let subtotal = 0;
  itemsBody.querySelectorAll("tr").forEach(tr => {
    const cant = Number(tr.querySelector(".it-cant").value) || 0;
    const precio = Number(tr.querySelector(".it-precio").value) || 0;
    subtotal += cant * precio;
  });
  const ivaPct = Number(ivaPctInput.value) || 0;
  itemsBody.querySelectorAll("tr").forEach(tr => {
    const cant = Number(tr.querySelector(".it-cant").value) || 0;
    const precio = Number(tr.querySelector(".it-precio").value) || 0;
    tr.querySelector(".it-importe").textContent = money(cant * precio);
  });
  const iva = subtotal * (ivaPct / 100);
  const total = subtotal + iva;
  subtotalTxt.textContent = money(subtotal);
  ivaTxt.textContent = money(iva);
  totalTxt.textContent = money(total);
}

itemsBody.addEventListener("input", (e) => {
  if (e.target.classList.contains("it-desc")) forzarMayusculas(e.target);
  recalcularTotales();
});
// En computadora, Enter dentro de un campo de pieza mandaba a guardar toda la nota (comportamiento
// normal de un <form>). Aquí, mejor agrega el siguiente renglón de pieza y deja el cursor listo
// para seguir escribiendo, como en una hoja de cálculo.
itemsBody.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (!e.target.matches(".it-cant, .it-desc, .it-precio")) return;
  e.preventDefault();
  filaItemVacia();
  const filas = itemsBody.querySelectorAll("tr");
  filas[filas.length - 1].querySelector(".it-desc").focus();
});
ivaPctInput.addEventListener("input", recalcularTotales);

// Calculadora para quitar el IVA a un importe (ej. el precio de un proveedor que ya lo trae
// incluido) — solo es una ayuda para sacar la cuenta antes de escribir el precio de la pieza,
// no se guarda ni se imprime con la nota.
const calcConIva = document.getElementById("calcConIva");
const calcSinIva = document.getElementById("calcSinIva");
function recalcularCalculadoraIva() {
  const conIva = Number(calcConIva.value) || 0;
  const ivaPct = Number(ivaPctInput.value) || 0;
  const sinIva = conIva / (1 + ivaPct / 100);
  calcSinIva.textContent = money(sinIva);
}
calcConIva.addEventListener("input", recalcularCalculadoraIva);
ivaPctInput.addEventListener("input", recalcularCalculadoraIva);

// Los datos de la nota se guardan en mayúsculas, aunque la orden de compra del cliente venga en minúsculas.
["cliente", "rfc", "domicilio", "oi", "folioCompra", "entrega", "placas", "vehiculo", "solicito"].forEach(id => {
  document.getElementById(id).addEventListener("input", (e) => forzarMayusculas(e.target));
});

// ===================== Sugerencias de cliente (desde el catálogo de Clientes) =====================
const clienteInput = document.getElementById("cliente");
const sugerenciasCliente = document.getElementById("sugerenciasCliente");

function ocultarSugerenciasCliente() {
  sugerenciasCliente.hidden = true;
  sugerenciasCliente.innerHTML = "";
}

function mostrarSugerenciasCliente() {
  const q = clienteInput.value.trim().toLowerCase();
  if (!q || typeof clientes === "undefined" || clientes.length === 0) {
    ocultarSugerenciasCliente();
    return;
  }
  const coincidencias = clientes
    .filter(c => (c.clave || "").toLowerCase().includes(q) || (c.razonSocial || "").toLowerCase().includes(q))
    .slice(0, 8);
  if (coincidencias.length === 0) {
    ocultarSugerenciasCliente();
    return;
  }
  sugerenciasCliente.innerHTML = coincidencias.map(c => `
    <div class="sugerencia-item" data-id="${c.id}">
      <strong>${c.clave || c.razonSocial}</strong>
      ${c.clave ? `<span>${c.razonSocial}</span>` : ""}
    </div>
  `).join("");
  sugerenciasCliente.hidden = false;
}

clienteInput.addEventListener("input", mostrarSugerenciasCliente);
clienteInput.addEventListener("focus", mostrarSugerenciasCliente);

const labelSelectSucursal = document.getElementById("labelSelectSucursal");
const selectSucursal = document.getElementById("selectSucursal");

sugerenciasCliente.addEventListener("mousedown", (e) => {
  // mousedown (no click) para que dispare antes del "blur" del input
  const item = e.target.closest(".sugerencia-item");
  if (!item) return;
  const cliente = clientes.find(c => c.id === item.dataset.id);
  if (!cliente) return;
  clienteInput.value = (cliente.razonSocial || cliente.clave || "").toUpperCase();
  document.getElementById("rfc").value = (cliente.rfc || "").toUpperCase();
  ocultarSugerenciasCliente();

  const sucursalesDeCliente = sucursales.filter(s => s.clienteId === cliente.id && s.activa !== false);
  if (sucursalesDeCliente.length > 1) {
    selectSucursal.innerHTML = `<option value="">Selecciona...</option>` +
      sucursalesDeCliente.map(s => `<option value="${s.id}">${s.nombre}${s.municipio ? " — " + s.municipio : ""}</option>`).join("");
    labelSelectSucursal.hidden = false;
    document.getElementById("domicilio").value = "";
    document.getElementById("entrega").value = "";
  } else {
    labelSelectSucursal.hidden = true;
    if (sucursalesDeCliente.length === 1) {
      document.getElementById("domicilio").value = formatearDomicilio(sucursalesDeCliente[0]) || sucursalesDeCliente[0].nombre;
      document.getElementById("entrega").value = sucursalesDeCliente[0].nombre;
    } else {
      document.getElementById("domicilio").value = formatearDomicilio(cliente);
    }
    document.getElementById("domicilio").focus();
  }
});

selectSucursal.addEventListener("change", () => {
  const s = sucursales.find(x => x.id === selectSucursal.value);
  if (!s) return;
  document.getElementById("domicilio").value = formatearDomicilio(s) || s.nombre;
  document.getElementById("entrega").value = s.nombre;
});

document.addEventListener("click", (e) => {
  if (!e.target.closest(".campo-con-sugerencias")) ocultarSugerenciasCliente();
});
itemsBody.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-accion='quitar-item']");
  if (!btn) return;
  if (itemsBody.querySelectorAll("tr").length > 1) {
    btn.closest("tr").remove();
    recalcularTotales();
  }
});
document.getElementById("btnAddItem").addEventListener("click", () => filaItemVacia());

// ===================== Importar datos desde el PDF de la orden de compra =====================
const MESES = { enero:1,febrero:2,marzo:3,abril:4,mayo:5,junio:6,julio:7,agosto:8,septiembre:9,octubre:10,noviembre:11,diciembre:12 };

// Distancia de edición (Levenshtein) de `patron` contra la mejor subcadena de `texto` (permite que
// el patrón empiece y termine en cualquier posición del texto, no solo comparar cadena completa).
function distanciaSubcadenaLevenshtein(patron, texto) {
  const n = patron.length;
  const m = texto.length;
  if (n === 0) return 0;
  let anterior = new Array(m + 1).fill(0); // empezar en cualquier posición del texto no cuesta nada
  for (let i = 1; i <= n; i++) {
    const actual = new Array(m + 1).fill(0);
    actual[0] = i;
    for (let j = 1; j <= m; j++) {
      const costoSustitucion = patron[i - 1] === texto[j - 1] ? 0 : 1;
      actual[j] = Math.min(
        anterior[j] + 1,
        actual[j - 1] + 1,
        anterior[j - 1] + costoSustitucion
      );
    }
    anterior = actual;
  }
  return Math.min(...anterior); // también se permite terminar en cualquier posición
}

// Deja solo letras (sin acentos) y números en mayúsculas, para comparar nombres sin que espacios,
// puntuación o acentos mal leídos por el OCR afecten la comparación.
function normalizarTexto(s) {
  return (s || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Z0-9]/g, "");
}

// Busca, dentro de UN renglón puntual ya identificado como "aquí debería ir el nombre del
// cliente" (ej. el encabezado tipo logo del formato "AP AUTOPLUS 1", que no trae ninguna etiqueta
// "Cliente:"), el cliente del catálogo cuyo nombre se parezca más (tolerante a errores de OCR).
//
// A propósito esto NO se corre contra todo el texto del documento — antes sí se hacía así, y
// terminó adivinando un cliente equivocado del catálogo (ej. "SIMSA") a partir de basura de OCR
// en cualquier parte del documento (número de serie, folio, etc.) que por casualidad se parecía lo
// suficiente. Al limitarlo a un solo renglón ya identificado por su posición, el margen de error
// (30%) solo puede fallar contra ESE renglón puntual, no contra cualquier cosa del documento.
function buscarClienteEnLinea(linea, listaClientes) {
  const textoNorm = normalizarTexto(linea);
  if (!textoNorm || !listaClientes || !listaClientes.length) return null;
  let mejor = null;
  let mejorProporcion = Infinity;
  for (const c of listaClientes) {
    const nombreCompleto = normalizarTexto(c.razonSocial || "");
    // El documento suele traer solo el nombre corto (ej. "AP AUTOPLUS 1"), sin la razón social
    // completa (ej. "AUTO PLUS SA DE CV") — se prueba también sin el tipo de sociedad al final,
    // y la clave corta, por si alguna de las dos se parece más al texto que el nombre completo.
    const nombreSinSufijo = nombreCompleto.replace(/(SADECV|SAPIDECV|SDERLDECV|SDERLMIDECV|SAB|SC|AC)$/, "");
    const clave = normalizarTexto(c.clave || "");
    const candidatos = [nombreCompleto, nombreSinSufijo, clave].filter(n => n.length >= 4);
    for (const nombre of candidatos) {
      const distancia = distanciaSubcadenaLevenshtein(nombre, textoNorm);
      const proporcion = distancia / nombre.length;
      if (proporcion < mejorProporcion) {
        mejorProporcion = proporcion;
        mejor = c;
      }
    }
  }
  return mejorProporcion <= 0.3 ? mejor : null;
}

// Renglones de encabezado ya cubiertos por otras etiquetas — para no confundirlos con el nombre
// del cliente al buscarlo entre los primeros renglones del documento (ver más abajo). A propósito
// no se exige un separador puntual (":" vs "-") después de la etiqueta — el OCR los lee distinto
// según el renglón (ej. "FECHA - 30/09/2026" en vez de "FECHA: ..."), y exigir uno específico dejó
// pasar "FECHA - ..." como si fuera el nombre del cliente.
const RE_LINEA_ENCABEZADO_CONOCIDA = /^FECHA\b|^FOLIO\b|^ORDEN\b|ORDEN\s+DE\s+COMPRA|^PROVEEDOR|^R\.?\s?F\.?\s?C\.?|^Ubicaci[oó]n|^Marca|^Tipo\b|^Modelo|^Color|^Descripcion|^Serie|Sub\s*Total|^IVA\b|^Total\b|^Pedido\s+por|^Autorizado\s+por/i;

function reconstruirLineasPdf(textContent) {
  const filas = [];
  for (const item of textContent.items) {
    const y = Math.round(item.transform[5]);
    const x = item.transform[4];
    let fila = filas.find(f => Math.abs(f.y - y) <= 2);
    if (!fila) { fila = { y, partes: [] }; filas.push(fila); }
    fila.partes.push({ x, texto: item.str });
  }
  filas.sort((a, b) => b.y - a.y);
  return filas
    .map(f => f.partes.sort((a, b) => a.x - b.x).map(p => p.texto).join(" ").replace(/\s+/g, " ").trim())
    .filter(l => l.length > 0);
}

// Un precio "bien formado" (con su punto decimal, ej. "1,280.00") o uno donde el OCR perdió el
// punto por completo (ej. "252800" o "2,52800" en vez de "2,528.00") — captura ambos casos para
// no perderse piezas completas cuando el punto no se lee (ver limpiarImporte). No hace falta
// distinguir cantidades/fechas sueltas (ej. "24" de "24 sep 26"): siempre se usa sobre el texto
// que ya quedó después de la descripción, no sobre el renglón completo. Sí hace falta, en cambio,
// descartar la fecha de entrega cuando el OCR la pega sin espacio con el día (ej. "15 oct 26"
// leído como "150ct 26", o "16 oct 26" como "1600t 26") — sin esto, ese número se cuela como si
// fuera un importe más y, al ser el último de la línea, se toma por error como el total real de
// la pieza. El "(?=(\d[\d,]{2,}))\1" en vez de "\d[\d,]{2,}" a secas es a propósito: sin eso, si
// el renglón de fecha entera no calza (ej. "1600t" por la "t" pegada), el motor de regex
// reintentaba con una racha más corta de dígitos ("160"), que SÍ seguía calzando porque el
// siguiente caracter ya era otro dígito ("0") y no una letra — bastaba para colarse igual.
const RE_IMPORTE = /\d[\d,]*\.\d{2}|(?=(\d[\d,]{2,}))\1(?!\.\d)(?![A-Za-zÁÉÍÓÚÑáéíóúñ])/g;

// Renglones que nunca son una pieza, aunque por casualidad tengan la forma "cantidad + texto +
// números" que buscan los intentos de abajo (ej. el encabezado "No. Orden de Compra: 17264 ...
// Fecha: 22/09/2026" se leyó pegado en un solo renglón y calzaba con esa forma, generando una
// "pieza" fantasma con el folio o el año como si fueran su precio; lo mismo pasa con el renglón de
// datos del vehículo/cliente, ej. "Cliente: ... Marca: FORD ... No.Serie: 1FTEW1EG9JFC76630",
// donde el No. de serie terminaba en "76630" y se leyó como si fuera un precio de $766.30).
const RE_LINEA_NO_ITEM = /\bSUB\s*TOTAL\b|\bTOTAL\b|\bIVA\b|\bIVA[A-Z0-9]{0,4}%|Orden\s+de\s+Compra|Recepci[oó]n|\bFecha\s*:|\bFOLIO\s*[:-]|Proveedor|Cliente\s*:|\bMarca\s*:|No\.?\s*Serie|No\.?\s*Puertas|El[eé]ctrico|\bModelo\s*:|\bColor\s*:|\bESTADO\s*:|DEDUCIBLE|IMPRESO\s+EL/i;

// Convierte a número un importe leído por OCR, tolerando:
// - Que la coma de miles se haya leído como un punto (ej. "$1,280.00" mal leído como "1.280.00"):
//   Number("1.280.00") da NaN por tener dos puntos.
// - Que el punto decimal se haya perdido por completo (ej. "$2,528.00" leído como "252800" o
//   "2,52800") — en ese caso se toman los últimos 2 dígitos como los centavos.
// En ambos casos, sin este ajuste, Number(...) daba NaN o un número 100 veces más grande, y el
// renglón completo (la pieza entera) se perdía en silencio.
function limpiarImporte(str) {
  const limpio = str.replace(/,/g, "");
  const partes = limpio.split(".");
  if (partes.length === 1) {
    const digitos = partes[0];
    return digitos.length <= 2 ? Number(digitos) : Number(digitos.slice(0, -2) + "." + digitos.slice(-2));
  }
  if (partes.length === 2) return Number(partes.join("."));
  const decimales = partes.pop();
  return Number(partes.join("") + "." + decimales);
}

// En el formato "AP AUTOPLUS 1", el precio unitario y el total de cada renglón siempre traen el
// mismo valor (la cantidad casi siempre es 1) — y el "$" que los antecede, de vez en cuando, el
// OCR lo lee como un "5" pegado al número (ej. "$768.00" leído como "5768.00"), sin ninguna señal
// que lo distinga de un dígito real del precio. Se usa esa coincidencia esperada entre ambas
// columnas para detectarlo: si no calzan y una es la otra con un "5" de más pegado al principio,
// se prefiere la que no lo trae. Si no calzan por otra razón (OCR corrompió las dos distinto), no
// hay forma de saber cuál es la buena, así que se deja el precio unitario de siempre.
function resolverPrecioUnitario(precioUnit, total) {
  if (precioUnit === total) return precioUnit;
  const su = String(precioUnit), st = String(total);
  if (su.length === st.length + 1 && su[0] === "5" && su.slice(1) === st) return total;
  if (st.length === su.length + 1 && st[0] === "5" && st.slice(1) === su) return precioUnit;
  return precioUnit;
}

// Corrige errores de OCR muy comunes (la "M" se confunde con "N", y la "I" de "IZQ" con el número
// "1") en palabras conocidas del vocabulario típico de estas órdenes.
function corregirErroresOCRComunes(texto) {
  return texto
    .replace(/\b1[Z7]Q\b/gi, "IZQ")
    .replace(/\bNARCO\b/gi, "MARCO")
    .replace(/\bCRONO\b/gi, "CROMO")
    .replace(/\bNG\b/g, "MG");
}

function parsearOrdenCompra(lineas) {
  const texto = lineas.join("\n");
  const datos = { items: [] };

  // Folio de compra: formato "OCUNI-218" (Auto Plus, viejo), "No. Orden de Compra: 17214"
  // (Martínez Abarca y otros), o "FOLIO :  61201" (Auto Plus, formato nuevo tipo "AP AUTOPLUS 1").
  const mFolioLetras = texto.match(/\b([A-Z]{2,8}-\d{2,6})\b/);
  // El OCR a veces mete basura entre la etiqueta y el número (ej. lee "Compra:" dos veces y deja
  // "Compra: pra: 17238"), por eso se tolera un poco de texto de por medio antes del número.
  // La palabra "Compra" en sí a veces se lee tan mal que ni queda reconocible (ej. "Ema:") — como
  // "No. Orden de" se lee de forma más confiable, ya no se exige "Compra" también.
  const mFolioNumerico = texto.match(/No[.,]?\s*Orden\s+de\s*[^\d\n]{0,25}(\d{3,8})/i);
  // El separador ":" de este formato a veces lo lee el OCR como "-", o lo pierde por completo.
  const mFolioAutoPlusNuevo = texto.match(/\bFOLIO\s*[:-]?\s*(\d+)/i);
  if (mFolioLetras) datos.folioCompra = mFolioLetras[1];
  else if (mFolioNumerico) datos.folioCompra = mFolioNumerico[1];
  else if (mFolioAutoPlusNuevo) datos.folioCompra = mFolioAutoPlusNuevo[1];

  // O/I: "ORDEN #932", "ORDEN :  24194" (Auto Plus, viejo), "ORDEN   N1122" (Auto Plus, con una
  // letra pegada al número — ej. para diferenciar el folio de un seguro) o "No. Recepción: 19729"
  // (Martínez Abarca). El separador a veces lo pierde el OCR por completo, así que también se
  // acepta sin separador.
  const mOi = texto.match(/ORDEN\s*[#:-]?\s*([A-Z]?\d+)/i);
  if (mOi) {
    datos.oi = mOi[1];
  } else {
    // A veces el OCR mete basura numérica entre la etiqueta y el número real (ej. la fecha, o un
    // pedazo suelto de otro renglón que quedó pegado: "No. Recepción: Fecha: 122 14/09/2026
    // 19252"). En vez de tratar de adivinar y saltarme cada variante de basura posible, se toma
    // el ÚLTIMO número de al menos 4 dígitos que aparezca en ese mismo renglón — el número de
    // recepción real siempre es el que queda al final, después de cualquier fecha o basura.
    const lineaRecepcion = lineas.find(l => /No[.,]?\s*Recepci[oó]n/i.test(l));
    if (lineaRecepcion) {
      const numeros = [...lineaRecepcion.matchAll(/\d{4,}/g)];
      if (numeros.length) datos.oi = numeros[numeros.length - 1][0];
    }
  }

  const mPlacas = texto.match(/PLACAS\s*:?\s*([A-Z0-9]{5,9})\b/i);
  if (mPlacas) datos.placas = mPlacas[1];

  const mVehiculo = texto.match(/VEH[ÍI]CULO\s+(.+?)(?:\n|$)/i);
  if (mVehiculo) {
    datos.vehiculo = mVehiculo[1].trim();
  } else {
    // Formato con Marca / Tipo / Modelo / Color por separado en vez de un solo campo "Vehículo"
    // (Auto Plus y Martínez Abarca). El vehículo se arma solo con estos 4 datos, en ese orden
    // (ej. "VOLKSWAGEN JETTA 2019 BLANCO"), sin agregar nada más. El separador ":" en este
    // formato a veces lo lee el OCR como "-" o "—" (em dash).
    // La etiqueta "Tipo:" (junto a la barra vertical que separa las columnas) se lee muy seguido
    // mal por el OCR, como "CIRO:", "CIN:" o "CNO:" — se salta ese texto tanto al buscar Marca
    // (para no capturarlo por error como si fuera la marca) como al buscar Tipo (probando esa
    // etiqueta mal leída como alternativa).
    const mMarca = texto.match(/Marca\s*[:\-—]?\s*(?:(?:DE\s+)?(?:CIRO|CIN|CNO)\s*[:\-—]?\s*)?([A-ZÁÉÍÓÚÑ0-9]+)/i);
    const mTipo = texto.match(/Tipo\s*[:\-—]?\s*([A-ZÁÉÍÓÚÑ0-9](?:[A-ZÁÉÍÓÚÑ0-9-]*[A-ZÁÉÍÓÚÑ0-9])?)/i)
      || texto.match(/\b(?:DE\s+)?(?:CIRO|CIN|CNO)\s*[:\-—]?\s*([A-ZÁÉÍÓÚÑ0-9](?:[A-ZÁÉÍÓÚÑ0-9-]*[A-ZÁÉÍÓÚÑ0-9])?)/i);
    const mModelo = texto.match(/Modelo\s*[:\-—]?\s*(\d{4})/i);
    const mColor = texto.match(/Color\s*[:\-—]?\s*([A-ZÁÉÍÓÚÑ]+)/i);
    // El truco de saltarse "CIRO:"/"CIN:"/"CNO:" a veces termina capturando, para Tipo, el mismo
    // valor que ya se tomó para Marca (cuando el OCR dejó las dos etiquetas juntas y sus dos
    // valores juntos después) — en ese caso se descarta ese valor repetido en vez de duplicarlo.
    const valorTipo = mTipo?.[1] && mTipo[1].toUpperCase() !== (mMarca?.[1] || "").toUpperCase() ? mTipo[1] : null;
    const partes = [mMarca?.[1], valorTipo, mModelo?.[1], mColor?.[1]].filter(Boolean);
    if (partes.length) datos.vehiculo = partes.join(" ");
  }

  const mFecha = texto.match(/(\d{1,2})\s+de\s+([a-záéíóú]+)\s+de\s+(\d{4})/i) || texto.match(/Fecha\s*:?\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/i);
  if (mFecha) {
    if (mFecha[2] && MESES[mFecha[2].toLowerCase()]) {
      const mes = MESES[mFecha[2].toLowerCase()];
      datos.fecha = `${mFecha[3]}-${String(mes).padStart(2, "0")}-${String(mFecha[1]).padStart(2, "0")}`;
    } else if (/^\d+$/.test(mFecha[2])) {
      datos.fecha = `${mFecha[3]}-${String(mFecha[2]).padStart(2, "0")}-${String(mFecha[1]).padStart(2, "0")}`;
    }
  }

  // Proveedor al que está dirigida la orden ("PROVEEDOR > NOMBRE" o "Proveedor: ..."), para confirmar que la orden es tuya.
  const mProveedor = texto.match(/NOMBRE\s+(.+?)(?:\s+VEH[ÍI]CULO|\n|$)/i) ||
    texto.match(/Proveedor\s*:?\s*(.+?)(?:\s+\||\s+Marca\s*:|\n|$)/i);
  if (mProveedor) datos.proveedorNombre = mProveedor[1].trim();

  // El RFC del cliente (quien emite la orden) aparece primero, en el encabezado, antes de la sección PROVEEDOR.
  const mRfcCliente = texto.match(/RFC\s+([A-ZÑ&]{3,4}\d{6}[A-Z0-9]{2,3})/i);
  if (mRfcCliente) datos.rfcCliente = mRfcCliente[1].toUpperCase();

  // Formato Martínez Abarca: el pie de página trae "IMPRESO EL: <fecha> <hora> por: <NOMBRE>" —
  // ese nombre es quien solicitó la orden. El OCR a veces deja basura pegada después del nombre
  // (ej. bordes de tabla mal leídos como "E E |"), así que solo se toma la racha inicial de
  // palabras "de verdad" (2+ letras cada una) y se corta en la primera letra suelta o símbolo.
  const mSolicito = texto.match(/IMPRESO\s+EL[^\n]*?\bpor\s*:?\s*(.+?)(?:\n|$)/i);
  if (mSolicito) {
    const mNombreLimpio = mSolicito[1].trim().match(/^([A-ZÁÉÍÓÚÑa-záéíóúñ]{2,}(?:\s+[A-ZÁÉÍÓÚÑa-záéíóúñ]{2,}){0,3})/);
    if (mNombreLimpio) datos.solicito = mNombreLimpio[1].trim();
  }

  // Formato "Auto Plus" (nuevo, PDF con texto real, no escaneado): el pie trae "Emitida por:
  // NOMBRE" — igual que "IMPRESO EL... por:" en Martínez Abarca, ese nombre es quien solicitó la
  // orden. Al ser texto real (no OCR) no hace falta la limpieza de basura del caso anterior.
  if (!datos.solicito) {
    const mEmitidaPor = texto.match(/Emitida\s+por\s*:?\s*(.+?)(?:\n|$)/i);
    if (mEmitidaPor) datos.solicito = mEmitidaPor[1].trim();
  }

  // Formato "AP AUTOPLUS 1": el campo "Ubicacion" indica a qué sucursal entregar (ej. "Equipo 4").
  // Solo "Equipo 4" tiene un mapeo conocido (Santo Domingo); cualquier otro valor (Equipo 1,
  // "Fuera Taller", etc.) se entrega por default en San Nicolás.
  const mUbicacion = texto.match(/Ubicaci[oó]n\s*:?\s*(.+?)(?:\n|$)/i);
  if (mUbicacion) {
    const valorUbicacion = mUbicacion[1].trim().toUpperCase();
    // El OCR a veces pierde la "E" de "Equipo" (o el separador ":"); por eso se busca "QUIPO 4"
    // en vez de exigir el texto exacto "EQUIPO 4".
    datos.domicilio = /QUIPO\s*4\b/.test(valorUbicacion) ? "SANTO DOMINGO" : "SAN NICOLAS";
  }

  // El nombre del cliente suele aparecer como línea propia justo debajo del folio,
  // antes de la línea con la dirección completa (que empieza igual y trae "·"). Solo aplica al
  // formato tipo Auto Plus (folio con letras); en formatos tipo Martínez Abarca no hay forma
  // confiable de adivinar el cliente por texto, así que se deja para elegir a mano.
  if (mFolioLetras) {
    const idxFolio = lineas.findIndex(l => l.includes(mFolioLetras[1]));
    for (let i = idxFolio + 1; i < Math.min(idxFolio + 4, lineas.length); i++) {
      const l = lineas[i];
      if (l && !l.includes("·") && l.length < 60 && !/^(PROVEEDOR|UNIDAD|NO\.|NOMBRE|RFC|ATENCIÓN)/i.test(l)) {
        const palabras = l.trim().split(/\s+/);
        if (palabras.length >= 2) {
          datos.domicilio = palabras[palabras.length - 1];
          datos.cliente = palabras.slice(0, -1).join(" ");
        } else {
          datos.cliente = l.trim();
        }
        break;
      }
    }
  }

  // Formato "Auto Plus" (nuevo, PDF con texto real): trae una etiqueta explícita "ENTREGAR EN"
  // con el nombre de la sucursal — mucho más confiable que adivinarlo por la posición del texto
  // (el bloque de arriba, pensado para cuando no existe esta etiqueta, y que además se equivoca
  // con sucursales de más de una palabra, ej. "San Nicolás": toma "San" como si fuera parte del
  // nombre del cliente y deja la sucursal nada más como "Nicolás"). Se quita el nombre del
  // negocio al principio si se repite (ej. "Auto Plus Universidad" → "Universidad", "Auto Plus
  // San Nicolás" → "San Nicolás"), igual que ya se registran las sucursales de este cliente (por
  // su nombre corto, sin repetir "Auto Plus") — y de paso corrige el cliente a secas "Auto Plus",
  // sin arrastrar palabras de la sucursal.
  const mEntregarEn = texto.match(/ENTREGAR\s+EN\s*:?\s*(.+?)(?:\n|$)/i);
  if (mEntregarEn) {
    const valorCompleto = mEntregarEn[1].trim();
    const mConNegocio = valorCompleto.match(/^(Auto\s+Plus)\s+(.+)$/i);
    if (mConNegocio) {
      datos.cliente = mConNegocio[1];
      datos.domicilio = mConNegocio[2].trim();
    } else if (valorCompleto) {
      datos.domicilio = valorCompleto;
    }
  }

  // Formato "AP AUTOPLUS 1": no trae ninguna etiqueta "Cliente:" — el nombre solo aparece como
  // encabezado tipo logo, en alguno de los primeros renglones del documento. Se busca ahí el
  // primer renglón que no sea ya una etiqueta conocida (FECHA, FOLIO, PROVEEDOR, etc.) y se
  // compara solo ESE renglón contra el catálogo (ver por qué en buscarClienteEnLinea).
  if (!datos.cliente && mFolioAutoPlusNuevo && typeof clientes !== "undefined" && clientes.length) {
    const lineaCliente = lineas.slice(0, 6).find(l =>
      l.length >= 3 && !RE_LINEA_ENCABEZADO_CONOCIDA.test(l) && /[A-ZÁÉÍÓÚÑ]{2,}/i.test(l)
    );
    if (lineaCliente) {
      const coincidencia = buscarClienteEnLinea(lineaCliente, clientes);
      if (coincidencia) datos.cliente = coincidencia.razonSocial || coincidencia.clave;
    }
  }

  // Renglones de piezas. Formatos posibles (el "$" es opcional, no todos lo traen):
  // - Con número de renglón e cantidad por separado: "1 DESCRIPCION 1 $1,188.00 $1,188.00" (Auto Plus, viejo).
  // - Solo con cantidad: "1 DESCRIPCION 1,470.00 1,470.00" (Martínez Abarca y otros).
  // - Cantidad con decimales y fecha de entrega al final: "1.00 DESCRIPCION $1,798.00 $1,798.00 21 sep. 26"
  //   (Auto Plus, formato nuevo tipo "AP AUTOPLUS 1").
  const reItemConIndice = /^(\d+)\s+(.+?)\s+(\d+)\s+\$?\s?([\d,]+\.\d{2})\s+\$?\s?([\d,]+\.\d{2})$/;
  const reItemSoloCantidad = /^(\d+)\s+(.+?)\s+\$?\s?([\d,]+\.\d{2})\s+\$?\s?([\d,]+\.\d{2})$/;
  const reItemConFechaEntrega = /^(\d+(?:\.\d+)?)\s+(.+?)\s+\$?\s?([\d,]+\.\d{2})\s+\$?\s?([\d,]+\.\d{2})\s+\S.*$/;
  for (const linea of lineas) {
    // Los renglones de SubTotal/IVA/Total (y algunos de encabezado) a veces se leen con basura
    // pegada que por accidente parece un renglón de pieza (ej. "A IVA16%: 224.00") — se descartan
    // antes de intentarlo.
    if (RE_LINEA_NO_ITEM.test(linea)) continue;
    const m5 = linea.match(reItemConIndice);
    if (m5) {
      datos.items.push({
        cantidad: Number(m5[3]) || 1,
        descripcion: m5[2].trim(),
        precioSinIva: Number(m5[4].replace(/,/g, "")) || 0,
      });
      continue;
    }
    const m4 = linea.match(reItemSoloCantidad);
    if (m4) {
      datos.items.push({
        cantidad: Number(m4[1]) || 1,
        descripcion: m4[2].trim(),
        precioSinIva: Number(m4[3].replace(/,/g, "")) || 0,
      });
      continue;
    }
    const mFecha2 = linea.match(reItemConFechaEntrega);
    if (mFecha2) {
      // Este formato siempre trae la cantidad con dos decimales (ej. "1.00"), y el OCR a veces
      // pierde el punto igual que con los importes (ver limpiarImporte) — sin esto, "1.00" leído
      // como "100" se guardaba como 100 piezas en vez de 1.
      const precioUnit = limpiarImporte(mFecha2[3]);
      const total = limpiarImporte(mFecha2[4]);
      datos.items.push({
        cantidad: limpiarImporte(mFecha2[1]) || 1,
        descripcion: mFecha2[2].trim(),
        precioSinIva: resolverPrecioUnitario(precioUnit, total) || 0,
      });
      continue;
    }
    // Último intento: el precio unitario a veces se lee corrupto (ej. "$1,408.00" como "$1.40800"),
    // pero el importe total casi siempre se lee bien. Se toma el ÚLTIMO número con dos decimales de
    // la línea como importe, y de ahí se calcula el precio unitario (importe ÷ cantidad). También
    // tolera que la cantidad (casi siempre "1") se haya leído como una sola letra suelta (ej. "L" o
    // "Y" en vez de "1") — en ese caso Number(...) da NaN y cae al valor por default de 1.
    const mCantidadDesc = linea.match(/^(\d+(?:\.\d+)?|[A-Za-zÑñ])\s+(.+)$/);
    if (mCantidadDesc) {
      const precios = [...mCantidadDesc[2].matchAll(RE_IMPORTE)];
      if (precios.length > 0) {
        const primerPrecio = precios[0];
        const ultimoPrecio = precios[precios.length - 1][0];
        // Si el precio unitario se corrompió tanto que ni siquiera se reconoce como número con
        // decimales (ej. "$2,240.00" leído como "$224000", sin coma ni punto), puede quedar pegado
        // a la descripción como un número suelto — también se quita. Y si se corrompió TAN mal que
        // ya ni parece número (ej. "773.00" leído como "a 00" o "7. 00"), queda un residuo corto
        // (una letra o un pedazo de número) separado por espacio de 1-2 dígitos sueltos, justo
        // antes del precio real — se quita ese residuo también.
        const descripcion = mCantidadDesc[2]
          .slice(0, primerPrecio.index)
          .replace(/\s*\$\s*$/, "")
          .replace(/(?:^|\s)\$?\d[\d,]{2,}\s*$/, "")
          .replace(/\s+[A-Za-zÑñ0-9.]{1,3}\s+\d{1,2}\s*$/, "")
          .trim();
        const cantidad = Number(mCantidadDesc[1]) || 1;
        const importe = limpiarImporte(ultimoPrecio);
        if (descripcion.length >= 3 && /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(descripcion) && importe > 0) {
          datos.items.push({
            cantidad,
            descripcion,
            precioSinIva: Math.round((importe / cantidad) * 100) / 100,
          });
        }
      }
    }
  }

  // Último recurso, solo si no se encontró ninguna pieza: a veces algo (ej. un sello encima del
  // texto) separa la descripción de sus precios en dos renglones distintos, en vez de uno solo. Se
  // busca un renglón de solo "cantidad + descripción" (sin ningún precio) y se empareja con el
  // renglón vecino si ese trae un par de precios sueltos.
  if (datos.items.length === 0) {
    for (let i = 0; i < lineas.length; i++) {
      const linea = lineas[i];
      if (RE_LINEA_NO_ITEM.test(linea)) continue;
      const mSoloDesc = linea.match(/^(\d+(?:\.\d+)?|[A-Za-zÑñ])\s+([A-ZÁÉÍÓÚÑáéíóúñ][A-ZÁÉÍÓÚÑa-záéíóúñ .,/]{2,})$/i);
      if (!mSoloDesc || /\d/.test(mSoloDesc[2])) continue;
      for (const vecina of [lineas[i + 1], lineas[i - 1]]) {
        if (!vecina || RE_LINEA_NO_ITEM.test(vecina)) continue;
        const precios = [...vecina.matchAll(RE_IMPORTE)];
        if (precios.length === 0) continue;
        const cantidad = Number(mSoloDesc[1]) || 1;
        const importe = limpiarImporte(precios[precios.length - 1][0]);
        if (importe > 0) {
          datos.items.push({
            cantidad,
            descripcion: mSoloDesc[2].trim(),
            precioSinIva: Math.round((importe / cantidad) * 100) / 100,
          });
        }
        break;
      }
    }
  }

  datos.items = datos.items.map(it => ({
    ...it,
    descripcion: corregirErroresOCRComunes(it.descripcion),
  }));
  if (datos.vehiculo) datos.vehiculo = corregirErroresOCRComunes(datos.vehiculo);

  return datos;
}

async function extraerDatosPdf(file, onProgreso) {
  if (!window.pdfjsLib) {
    throw new Error("No se pudo cargar el lector de PDF. Revisa tu conexión a internet y recarga la página.");
  }
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  const buffer = await file.arrayBuffer();
  const doc = await window.pdfjsLib.getDocument({ data: buffer }).promise;
  const pagina = await doc.getPage(1);
  const contenido = await pagina.getTextContent();
  const lineas = reconstruirLineasPdf(contenido);

  // Algunos PDF son en realidad una foto/escaneo de la orden (una imagen incrustada, sin texto
  // real) — pdf.js no puede extraer nada de esos. En ese caso se dibuja la página en un canvas y
  // se lee con el mismo OCR que se usa para fotos.
  const textoPlano = lineas.join(" ").trim();
  if (textoPlano.length < 20) {
    const viewport = pagina.getViewport({ scale: 2 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await pagina.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    return extraerDatosImagen(blob, onProgreso);
  }

  return parsearOrdenCompra(lineas);
}

// Agrupa las palabras reconocidas por OCR en renglones según su posición vertical, igual que se
// hace con el texto del PDF, para poder usar el mismo analizador de texto.
//
// En documentos con renglones muy juntos (ej. la tabla de piezas de Martínez Abarca, con ~20px
// entre renglones), agrupar por "banda fija" alrededor de un ancla (como se hacía antes) mezclaba
// renglones vecinos, porque el texto y los precios de un mismo renglón a veces caen en Y distintas
// dentro de esa misma banda. En vez de eso, se ordenan todas las palabras por su Y y se empieza un
// renglón nuevo cada vez que hay un salto vertical grande (>8px) entre una palabra y la siguiente —
// esto sigue uniendo las palabras de un mismo renglón aunque su Y varíe un poco, sin saltarse a la
// fila de abajo.
function reconstruirLineasOCR(words) {
  const candidatos = words
    .filter(w => w.text && w.text.trim())
    .map(w => ({ texto: w.text, x: w.bbox.x0, yc: (w.bbox.y0 + w.bbox.y1) / 2 }))
    .sort((a, b) => a.yc - b.yc);
  const filas = [];
  let filaActual = null;
  let ultimoYc = null;
  for (const w of candidatos) {
    if (filaActual === null || (w.yc - ultimoYc) > 8) {
      filaActual = [];
      filas.push(filaActual);
    }
    filaActual.push(w);
    ultimoYc = w.yc;
  }
  return filas
    .map(f => f.sort((a, b) => a.x - b.x).map(p => p.texto).join(" ").replace(/\s+/g, " ").trim())
    .filter(l => l.length > 0);
}

async function ejecutarOcr(file, psm, onProgreso) {
  const worker = await window.Tesseract.createWorker("spa", 1, {
    logger: (m) => {
      if (onProgreso && m.status === "recognizing text") onProgreso(Math.round((m.progress || 0) * 100));
    },
  });
  if (psm) await worker.setParameters({ tessedit_pageseg_mode: psm });
  try {
    const resultado = await worker.recognize(file);
    return reconstruirLineasOCR(resultado.data.words || []);
  } finally {
    await worker.terminate();
  }
}

async function extraerDatosImagen(file, onProgreso) {
  if (!window.Tesseract) {
    throw new Error("No se pudo cargar el lector de imágenes (OCR). Revisa tu conexión a internet y recarga la página.");
  }
  // Primera pasada con el modo automático de OCR: es el que mejor detecta el logo/encabezado
  // del cliente (necesario para identificarlo en el catálogo), pero a veces se salta el folio de
  // compra si viene en fuente chica, o pierde alguna pieza.
  const lineas = await ejecutarOcr(file, null, onProgreso);
  const datos = parsearOrdenCompra(lineas);
  // Diagnóstico: si falta alguna pieza que sí trae el documento (ej. el caso reportado con
  // "COFRE"), esto se guarda para poder mostrarlo en pantalla (botón "Ver texto leído por OCR")
  // y así ver exactamente qué leyó el OCR renglón por renglón, sin necesitar la consola del
  // navegador — más fácil de mandar en una captura para reportar un error.
  let lineasParaMostrar = lineas;

  if (!datos.folioCompra || !datos.oi || datos.items.length === 0) {
    // Segunda pasada en modo "columna única" (PSM 4): lee mejor folios/números pequeños y
    // renglones de piezas, a costa de leer peor el logo. Solo se usa para rellenar lo que faltó
    // en la primera pasada.
    const lineasColumna = await ejecutarOcr(file, "4", onProgreso);
    const datosColumna = parsearOrdenCompra(lineasColumna);
    lineasParaMostrar = lineas.length >= lineasColumna.length ? lineas : lineasColumna;
    if (!datos.folioCompra && datosColumna.folioCompra) datos.folioCompra = datosColumna.folioCompra;
    if (!datos.oi && datosColumna.oi) datos.oi = datosColumna.oi;
    if (!datos.domicilio && datosColumna.domicilio) datos.domicilio = datosColumna.domicilio;
    if (datosColumna.items.length > datos.items.length) {
      datos.items = datosColumna.items;
      lineasParaMostrar = lineasColumna;
    }
  }

  datos.esImagenOCR = true;
  datos.lineasOcr = lineasParaMostrar;
  return datos;
}

const inputPdfOrden = document.getElementById("inputPdfOrden");
const pdfImportMsg = document.getElementById("pdfImportMsg");
const dropzonePdf = document.getElementById("dropzonePdf");

// Orden de compra recién importada (PDF o foto), pendiente de guardarse junto con la nota cuando
// se le dé clic a "Guardar". Se sube a Supabase Storage en cuanto se importa, no hasta guardar,
// para no tener que conservar el archivo original en memoria hasta ese momento.
let ordenCompraPendiente = null; // { url, tipo: "pdf" | "imagen" }

// Las fotos de celular salen a resolución de varios megapíxeles — mucha más de la que hace
// falta para verse nítida en pantalla o impresa tamaño carta, y eso fue justo lo que llenó el
// GB gratis de Supabase Storage (puro peso de cámara, no de contenido). Antes de guardar
// cualquier foto se reduce al tamaño indicado y se exporta como JPEG a la calidad dada — sigue
// viéndose bien, pero pesa una fracción de lo original. Si algo sale mal (navegador raro,
// archivo corrupto) o la "compresión" termina pesando más que el original, se sube el archivo
// tal cual en vez de arriesgar la subida completa por esto.
async function comprimirImagen(file, maxDim = 1600, calidad = 0.75) {
  try {
    const bitmap = await createImageBitmap(file);
    const escala = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const ancho = Math.round(bitmap.width * escala);
    const alto = Math.round(bitmap.height * escala);
    const canvas = document.createElement("canvas");
    canvas.width = ancho;
    canvas.height = alto;
    canvas.getContext("2d").drawImage(bitmap, 0, 0, ancho, alto);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", calidad));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

// Convierte una foto (cualquier formato: jpg, png, webp...) en un PDF de una sola página, para
// que la orden de compra siempre se pueda ver/imprimir como PDF, sin importar el formato original.
async function imagenComoPdfBlob(file) {
  if (!window.jspdf) throw new Error("No se pudo cargar el generador de PDF (jsPDF).");
  const bitmap = await createImageBitmap(file);
  // Igual que comprimirImagen(): no hace falta meter la foto a resolución de cámara completa en
  // el PDF — ya se leyó con OCR a su resolución original ANTES de llegar aquí (ver
  // procesarPdfSeleccionado), así que achicarla en este punto no afecta esa lectura.
  const escala = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const ancho = Math.round(bitmap.width * escala);
  const alto = Math.round(bitmap.height * escala);
  const canvas = document.createElement("canvas");
  canvas.width = ancho;
  canvas.height = alto;
  canvas.getContext("2d").drawImage(bitmap, 0, 0, ancho, alto);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({
    orientation: ancho > alto ? "landscape" : "portrait",
    unit: "px",
    format: [ancho, alto],
  });
  pdf.addImage(dataUrl, "JPEG", 0, 0, ancho, alto);
  return pdf.output("blob");
}

// Recorta la esquina superior derecha de la foto de una nota impresa, que es justo donde va el
// folio (grande y solo). Leer con OCR nada más ese pedacito, sin el resto de la nota alrededor
// (tabla de piezas, domicilio, etc.) para distraer a Tesseract, lee el folio con mucha más certeza.
async function recortarEsquinaSuperiorDerecha(file) {
  const bitmap = await createImageBitmap(file);
  const ancho = Math.round(bitmap.width * 0.55);
  const alto = Math.round(bitmap.height * 0.28);
  const x = bitmap.width - ancho;
  const canvas = document.createElement("canvas");
  canvas.width = ancho;
  canvas.height = alto;
  canvas.getContext("2d").drawImage(bitmap, x, 0, ancho, alto, 0, 0, ancho, alto);
  return await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
}

// Genera un QR con el folio de la nota (nada más el folio, ej. "NV-0007"), para imprimirlo junto
// a la fecha/cliente/RFC. Leer un QR con la cámara es mucho más rápido y confiable que leer texto
// por OCR, así que es la primera opción al emparejar la foto de una nota con su registro.
function generarFolioQrDataUrl(folio) {
  if (!window.qrcode) {
    console.error("No se generó el QR de la nota: la librería qrcode-generator.min.js no cargó.");
    return null;
  }
  try {
    const qr = window.qrcode(0, "M");
    qr.addData(folio);
    qr.make();
    return qr.createDataURL(8, 4);
  } catch (err) {
    console.error("No se generó el QR de la nota:", err);
    return null;
  }
}

// Busca un QR en la foto de una nota y devuelve el texto que trae adentro (el folio), o null si
// no encuentra ninguno. Intenta primero solo con la esquina superior derecha (donde se imprime el
// QR, junto a fecha/cliente/RFC) y, si ahí no encuentra nada, con la imagen completa, por si la
// foto no encuadra bien esa esquina.
async function leerFolioDeQr(file) {
  if (!window.jsQR) return null;
  for (const candidato of [await recortarEsquinaSuperiorDerecha(file).catch(() => null), file]) {
    if (!candidato) continue;
    try {
      const bitmap = await createImageBitmap(candidato);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const resultado = window.jsQR(imageData.data, imageData.width, imageData.height);
      if (resultado && resultado.data) return resultado.data.trim();
    } catch {
      // Sigue con el siguiente candidato (la imagen completa).
    }
  }
  return null;
}

// Huella digital (SHA-256, en hexadecimal) del archivo tal cual se seleccionó, antes de cualquier
// conversión/compresión — así dos subidas del mismo PDF o foto dan siempre el mismo hash, sin
// importar el nombre con el que se haya guardado cada vez. Sirve para avisar si ese mismo
// documento ya se usó antes en otra nota (ver procesarPdfSeleccionado).
async function hashDeArchivo(file) {
  const buffer = await file.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(hashBuffer)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function subirOrdenCompra(file, esImagen) {
  try {
    // Las fotos se convierten a PDF antes de guardarlas, para que siempre se puedan ver/imprimir
    // como un PDF normal (ej. las de Martínez Abarca, que llegan como foto).
    const archivoParaSubir = esImagen ? await imagenComoPdfBlob(file) : file;
    const ruta = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const { error } = await sb.storage.from("ordenes-compra").upload(ruta, archivoParaSubir, { contentType: "application/pdf" });
    if (error) {
      console.error("No se pudo guardar la orden de compra en Storage:", error);
      return { ok: false, error: error.message };
    }
    const { data } = sb.storage.from("ordenes-compra").getPublicUrl(ruta);
    return { ok: true, url: data.publicUrl, tipo: "pdf" };
  } catch (err) {
    console.error("No se pudo guardar la orden de compra en Storage:", err);
    return { ok: false, error: err.message };
  }
}

// Sube la foto tomada con la cámara como evidencia de entrega (se guarda tal cual, sin
// convertir a PDF, ya que solo se necesita poder verla, no imprimirla con formato). El folio ya
// se leyó (QR/OCR) con el archivo ORIGINAL antes de llegar aquí (ver procesarEvidenciasGeneral),
// así que comprimirla en este punto no afecta esa lectura.
async function subirEvidenciaEntrega(file) {
  try {
    const archivoParaSubir = await comprimirImagen(file);
    const ruta = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const { error } = await sb.storage.from("evidencias-entrega").upload(ruta, archivoParaSubir, { contentType: archivoParaSubir.type || "image/jpeg" });
    if (error) {
      console.error("No se pudo guardar la evidencia de entrega en Storage:", error);
      return { ok: false, error: error.message };
    }
    const { data } = sb.storage.from("evidencias-entrega").getPublicUrl(ruta);
    return { ok: true, url: data.publicUrl };
  } catch (err) {
    console.error("No se pudo guardar la evidencia de entrega en Storage:", err);
    return { ok: false, error: err.message };
  }
}

// Igual que subirEvidenciaEntrega, pero en su propio bucket — una foto de la pieza que regresó
// el cliente, adjunta a una devolución en particular (no a la nota completa, ya que una misma
// nota puede tener varias devoluciones separadas).
async function subirEvidenciaDevolucion(file) {
  try {
    const archivoParaSubir = await comprimirImagen(file);
    const ruta = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const { error } = await sb.storage.from("evidencias-devolucion").upload(ruta, archivoParaSubir, { contentType: archivoParaSubir.type || "image/jpeg" });
    if (error) {
      console.error("No se pudo guardar la evidencia de devolución en Storage:", error);
      return { ok: false, error: error.message };
    }
    const { data } = sb.storage.from("evidencias-devolucion").getPublicUrl(ruta);
    return { ok: true, url: data.publicUrl };
  } catch (err) {
    console.error("No se pudo guardar la evidencia de devolución en Storage:", err);
    return { ok: false, error: err.message };
  }
}

// Las facturas (CFDI) que se anexan como documento adicional traen su folio bien marcado y en
// texto real (no es una foto/escaneo), siempre como "FOLIO: F2698" cerca del inicio — a
// diferencia de las órdenes de compra, aquí no hace falta todo el aparato de OCR/tolerancia a
// errores: nada más se busca ese patrón en el texto del PDF. Si no se encuentra (no es una
// factura, o trae otro formato), se deja en blanco para llenarlo a mano.
function buscarFolioFacturaEnTexto(texto) {
  const m = texto.match(/\bFOLIO\s*:\s*([A-Z]?\d{2,})\b/i);
  return m ? m[1].toUpperCase() : "";
}
async function extraerFolioFacturaDeBuffer(buffer) {
  if (!window.pdfjsLib) return "";
  try {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    const doc = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    const pagina = await doc.getPage(1);
    const contenido = await pagina.getTextContent();
    const texto = contenido.items.map(it => it.str).join(" ");
    return buscarFolioFacturaEnTexto(texto);
  } catch {
    return "";
  }
}
async function extraerFolioFacturaDePdf(file) {
  return extraerFolioFacturaDeBuffer(await file.arrayBuffer());
}
// Igual que extraerFolioFacturaDePdf, pero para un documento que ya se subió antes (se baja de
// su URL en Storage en vez de leerlo del selector de archivos) — sirve para completar el folio
// de facturas que se habían anexado antes de que existiera este campo (ver
// detectarFoliosFacturaPendientes).
async function extraerFolioFacturaDeUrl(url) {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return "";
    return extraerFolioFacturaDeBuffer(await resp.arrayBuffer());
  } catch {
    return "";
  }
}

// Para avisar si una factura que se anexa no cuadra con el total de la nota (ej. se subió la
// factura equivocada, o viene con un monto distinto por error). Busca el renglón de "Total" más
// cercano al final del PDF (y no uno de "Subtotal"), que en una factura (CFDI) normal es el total
// final ya con IVA. A diferencia del folio, aquí si no se logra leer el monto (PDF escaneado,
// formato raro, etc.) SÍ se avisa — "no pude leerlo, revísalo tú" es mejor que quedarse callado y
// que una factura mal armada pase sin que nadie se entere.
//
// IMPORTANTE: a diferencia del folio (que viene suelto en el encabezado), el total casi siempre
// está en una tabla — "TOTAL A PAGAR" en una columna y su importe en otra. pdf.js entrega el
// texto en el orden en que el PDF lo dibuja internamente, que para una tabla casi nunca es el
// orden en que se LEE en pantalla (ej. puede traer primero todos los renglones de una columna y
// hasta después los de la otra) — por eso no basta con juntar todo el texto en una sola cadena y
// buscar el número que sigue a la palabra "Total": muchas veces ese número pertenece a otra
// columna. Por eso aquí se reconstruyen los renglones por posición real en la página (mismo
// método que ya se usa para leer las piezas de una orden de compra, ver reconstruirLineasPdf) y
// se busca el importe DENTRO del renglón que de verdad dice "Total" — no el que resulte estar
// cerca en el texto plano.
const TOLERANCIA_MONTO_FACTURA = 1; // pesos — "pueden variar algunos centavos" por redondeo.
function buscarMontoFacturaEnLineas(lineas) {
  const renglonTotal = [...lineas].reverse().find(l => /(?<!sub)\btotal\b/i.test(l));
  if (!renglonTotal) return null;
  const importes = [...renglonTotal.matchAll(/\$?\s*([\d,]+\.\d{2})/g)];
  if (importes.length === 0) return null;
  return Number(importes[importes.length - 1][1].replace(/,/g, ""));
}
async function extraerMontoFacturaDeBuffer(buffer) {
  if (!window.pdfjsLib) return null;
  try {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    const doc = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    const pagina = await doc.getPage(1);
    const contenido = await pagina.getTextContent();
    const lineas = reconstruirLineasPdf(contenido);
    return buscarMontoFacturaEnLineas(lineas);
  } catch {
    return null;
  }
}
async function extraerMontoFacturaDePdf(file) {
  return extraerMontoFacturaDeBuffer(await file.arrayBuffer());
}

// Sube un documento adicional (foto o PDF) anexado a una nota ya existente, ej. evidencia de una
// modificación posterior — a diferencia de la orden de compra y la evidencia de entrega, aquí
// puede haber varios por nota, así que se guarda como lista en vez de una sola URL. Si es foto,
// se comprime igual que las demás; un PDF se deja tal cual (ahí no aplica, y ya suele venir
// liviano — es texto, no una imagen de cámara).
async function subirDocumentoExtra(file) {
  try {
    const archivoParaSubir = file.type.startsWith("image/") ? await comprimirImagen(file) : file;
    // comprimirImagen() devuelve el mismo "file" de entrada (sin tocar) cuando no comprimió nada
    // (falló, o no valía la pena) — si sí devolvió un blob nuevo, es un JPEG, así que la
    // extensión guardada debe decir ".jpg" y no la original (ej. ".png"), para no guardar un
    // archivo cuyo contenido no corresponde con su extensión.
    const ext = archivoParaSubir !== file
      ? "jpg"
      : (file.name.split(".").pop() || "").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
    const ruta = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await sb.storage.from("documentos-extra").upload(ruta, archivoParaSubir, { contentType: archivoParaSubir.type || file.type || "application/octet-stream" });
    if (error) {
      console.error("No se pudo guardar el documento adicional en Storage:", error);
      return { ok: false, error: error.message };
    }
    const { data } = sb.storage.from("documentos-extra").getPublicUrl(ruta);
    return { ok: true, url: data.publicUrl };
  } catch (err) {
    console.error("No se pudo guardar el documento adicional en Storage:", err);
    return { ok: false, error: err.message };
  }
}

async function procesarPdfSeleccionado(file) {
  if (!file) return;
  const esPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  const esImagen = file.type.startsWith("image/");
  if (!esPdf && !esImagen) {
    pdfImportMsg.textContent = "Ese archivo no es un PDF ni una imagen. Arrastra o elige el PDF o la foto de la orden de compra.";
    pdfImportMsg.className = "pdf-import-msg error";
    pdfImportMsg.hidden = false;
    return;
  }
  pdfImportMsg.hidden = false;
  pdfImportMsg.className = "pdf-import-msg";
  pdfImportMsg.textContent = "Revisando el documento...";

  // Antes de leer nada: ¿este mismo archivo (PDF o foto) ya se usó para otra nota? Compara por
  // huella digital, no por nombre, así que detecta el mismo documento aunque se haya guardado o
  // renombrado distinto. No bloquea — nada más avisa y deja decidir si de todas formas se
  // continúa (ej. una orden legítima que el cliente volvió a mandar, o una nota que se borró y se
  // vuelve a capturar).
  const idNotaActual = document.getElementById("notaId").value;
  const hashArchivo = await hashDeArchivo(file);
  const notaDuplicada = notas.find(n => n.ordenCompraHash && n.ordenCompraHash === hashArchivo && n.id !== idNotaActual);
  if (notaDuplicada) {
    const seguir = confirm(
      `⚠️ Este mismo documento ya se usó antes, en la nota ${notaDuplicada.folioInterno} ` +
      `(${fechaLegible(notaDuplicada.fecha)}, cliente ${notaDuplicada.cliente}).\n\n` +
      `¿Quieres continuar de todas formas?`
    );
    if (!seguir) {
      pdfImportMsg.textContent = "Importación cancelada — el documento ya se había usado en otra nota.";
      pdfImportMsg.className = "pdf-import-msg error";
      pdfImportMsg.hidden = false;
      return;
    }
  }

  pdfImportMsg.textContent = esImagen ? "Leyendo la imagen (esto puede tardar unos segundos)... 0%" : "Leyendo el PDF...";
  try {
    const datos = esImagen
      ? await extraerDatosImagen(file, (pct) => { pdfImportMsg.textContent = `Leyendo la imagen (esto puede tardar unos segundos)... ${pct}%`; })
      : await extraerDatosPdf(file, (pct) => { pdfImportMsg.textContent = `Leyendo el PDF (esto puede tardar unos segundos)... ${pct}%`; });

    // Antes esto era un candado que bloqueaba TODO si el proveedor no calzaba con el negocio —
    // pero el OCR a veces mezcla el renglón de "Proveedor" con el de "Cliente" (van muy juntos en
    // el documento) o de plano pierde alguna palabra, y eso tiraba a la basura datos que sí se
    // habían leído bien (piezas, folio, orden de ingreso...). Ahora nada más se avisa, sin dejar
    // de importar lo demás — la revisión final la sigue haciendo la persona antes de guardar.
    const nombreEsperado = (config.nombre_legal || config.business_name || "PEDRO").trim().split(/\s+/)[0].toUpperCase();
    const proveedorSospechoso = !!(datos.proveedorNombre && !datos.proveedorNombre.toUpperCase().includes(nombreEsperado));

    // Guarda el archivo original (PDF o foto) para poder imprimirlo junto con la nota más
    // adelante. Si falla (ej. sin conexión, o falta correr schema_orden_compra.sql), no bloquea
    // el resto de la importación, pero se avisa en el mensaje final para que se note.
    const resultadoSubidaArchivo = await subirOrdenCompra(file, esImagen);
    ordenCompraPendiente = resultadoSubidaArchivo.ok ? { ...resultadoSubidaArchivo, hash: hashArchivo } : null;

    // Cruza el cliente/sucursal detectados en el PDF contra el catálogo de Clientes, para usar
    // la razón social, el RFC y el domicilio completo ya registrados en vez del texto crudo del PDF.
    let clienteCatalogo = null;
    let sucursalCatalogo = null;
    if (datos.cliente) {
      const q = datos.cliente.trim().toLowerCase();
      clienteCatalogo = clientes.find(c =>
        (c.clave || "").trim().toLowerCase() === q ||
        (c.razonSocial || "").trim().toLowerCase() === q ||
        (c.clave && q.includes(c.clave.trim().toLowerCase()))
      ) || null;
    }
    if (clienteCatalogo && datos.domicilio) {
      // normalizarTexto (sin acentos/espacios/puntuación) en vez de un simple toLowerCase(): el
      // PDF a veces trae el nombre de la sucursal con acento (ej. "San Nicolás") y en el catálogo
      // está registrada sin él (ej. "SAN NICOLAS") — con solo mayúsculas/minúsculas esos dos
      // textos nunca calzan, aunque sea exactamente la misma sucursal.
      const qd = normalizarTexto(datos.domicilio);
      sucursalCatalogo = sucursales.find(s =>
        s.clienteId === clienteCatalogo.id && normalizarTexto(s.nombre) === qd
      ) || null;
    }

    // A propósito NO se usa datos.fecha para llenar el campo Fecha: la nota debe quedar con la
    // fecha de HOY (la del día en que de verdad se está vendiendo/entregando), aunque la orden de
    // compra traiga una fecha distinta (ej. se armó o se mandó días antes).
    document.getElementById("cliente").value = clienteCatalogo
      ? (clienteCatalogo.razonSocial || clienteCatalogo.clave).toUpperCase()
      : (datos.cliente ? datos.cliente.toUpperCase() : document.getElementById("cliente").value);
    if (clienteCatalogo?.rfc) document.getElementById("rfc").value = clienteCatalogo.rfc.toUpperCase();
    else if (datos.rfcCliente) document.getElementById("rfc").value = datos.rfcCliente;

    // Sucursales activas del cliente detectado, para replicar el mismo criterio que al elegir
    // cliente a mano: si solo tiene una, se usa directo; si no tiene ninguna, se usa su domicilio
    // general.
    const sucursalesDelCliente = clienteCatalogo
      ? sucursales.filter(s => s.clienteId === clienteCatalogo.id && s.activa !== false)
      : [];

    if (sucursalCatalogo) {
      document.getElementById("domicilio").value = formatearDomicilio(sucursalCatalogo) || sucursalCatalogo.nombre;
      document.getElementById("entrega").value = sucursalCatalogo.nombre;
    } else if (datos.domicilio) {
      // El documento sí traía un nombre de sucursal/domicilio, pero no coincide con ninguna
      // registrada para este cliente — se deja el texto crudo y se avisa para que se revise.
      document.getElementById("domicilio").value = datos.domicilio.toUpperCase();
      document.getElementById("entrega").value = datos.domicilio.toUpperCase();
    } else if (clienteCatalogo && sucursalesDelCliente.length === 1) {
      document.getElementById("domicilio").value = formatearDomicilio(sucursalesDelCliente[0]) || sucursalesDelCliente[0].nombre;
      document.getElementById("entrega").value = sucursalesDelCliente[0].nombre;
    } else if (clienteCatalogo) {
      // El documento no trae domicilio/sucursal (ej. formatos leídos por OCR sin ese dato) —
      // se usa el domicilio general ya registrado para este cliente.
      const domicilioGeneral = formatearDomicilio(clienteCatalogo);
      if (domicilioGeneral) document.getElementById("domicilio").value = domicilioGeneral;
    }

    if (datos.oi) document.getElementById("oi").value = datos.oi.toUpperCase();
    if (datos.folioCompra) document.getElementById("folioCompra").value = datos.folioCompra.toUpperCase();
    if (datos.placas) document.getElementById("placas").value = datos.placas.toUpperCase();
    if (datos.vehiculo) document.getElementById("vehiculo").value = datos.vehiculo.toUpperCase();
    if (datos.solicito) document.getElementById("solicito").value = datos.solicito.toUpperCase();

    if (datos.items.length > 0) {
      itemsBody.innerHTML = "";
      datos.items.forEach(it => filaItemVacia({ ...it, descripcion: it.descripcion.toUpperCase() }));
    }
    recalcularTotales();

    // Si se leyó con OCR, se deja un desplegable con el texto crudo, renglón por renglón — así,
    // si falta o se lee mal algún dato (ej. una pieza completa), se puede mandar una captura de
    // eso para diagnosticarlo, sin necesitar abrir la consola del navegador.
    const verTextoOcrHtml = datos.lineasOcr
      ? `<details class="detalle-ocr"><summary>Ver texto leído por OCR</summary><pre>${escapeHtml(datos.lineasOcr.join("\n"))}</pre></details>`
      : "";

    const camposEncontrados = Object.keys(datos).filter(k => k !== "items" && k !== "esImagenOCR" && k !== "lineasOcr" && datos[k]).length;
    if (camposEncontrados === 0 && datos.items.length === 0) {
      const msg = esImagen
        ? "No se pudo leer ningún dato reconocible en esta imagen (puede ser por baja calidad de foto, sellos o firmas encima del texto). Llena la nota a mano."
        : "No se encontraron datos reconocibles en este PDF. Llena la nota a mano.";
      pdfImportMsg.innerHTML = escapeHtml(msg) + verTextoOcrHtml;
      pdfImportMsg.className = "pdf-import-msg error";
    } else {
      const notaSucursal = sucursalCatalogo
        ? ` Sucursal detectada: ${sucursalCatalogo.nombre}.`
        : (clienteCatalogo && datos.domicilio ? ` No encontré una sucursal registrada llamada "${datos.domicilio.toUpperCase()}" para este cliente — revisa el domicilio.` : "");
      const notaOCR = (esImagen || datos.esImagenOCR) ? " ⚠️ Se leyó con reconocimiento de texto (OCR) — puede tener errores, revisa cada dato con más cuidado que con un PDF." : "";
      const notaArchivo = !resultadoSubidaArchivo.ok
        ? ` ⚠️ No se pudo guardar el archivo original para imprimirlo junto con la nota (${resultadoSubidaArchivo.error}).`
        : "";
      const notaProveedor = proveedorSospechoso
        ? ` ⚠️ No pude confirmar que esta orden sea para ${config.business_name || "tu negocio"} (leí el proveedor como "${datos.proveedorNombre}") — verifica que sea la orden correcta.`
        : "";
      const msg = `✓ Datos importados de "${file.name}" (${datos.items.length} pieza(s)).${notaSucursal}${notaOCR}${notaArchivo}${notaProveedor} Revisa que todo esté correcto antes de guardar.`;
      pdfImportMsg.innerHTML = escapeHtml(msg) + verTextoOcrHtml;
      pdfImportMsg.className = "pdf-import-msg exito";
    }
    pdfImportMsg.hidden = false;
  } catch (err) {
    pdfImportMsg.textContent = "No se pudo leer el PDF: " + err.message;
    pdfImportMsg.className = "pdf-import-msg error";
    pdfImportMsg.hidden = false;
  }
}

inputPdfOrden.addEventListener("change", async (e) => {
  await procesarPdfSeleccionado(e.target.files[0]);
  inputPdfOrden.value = "";
});

let contadorArrastre = 0;
["dragenter", "dragover"].forEach(evento => {
  dropzonePdf.addEventListener(evento, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzonePdf.classList.add("arrastrando");
  });
});
dropzonePdf.addEventListener("dragenter", () => { contadorArrastre++; });
dropzonePdf.addEventListener("dragleave", (e) => {
  e.preventDefault();
  e.stopPropagation();
  contadorArrastre = Math.max(0, contadorArrastre - 1);
  if (contadorArrastre === 0) dropzonePdf.classList.remove("arrastrando");
});
dropzonePdf.addEventListener("drop", async (e) => {
  e.preventDefault();
  e.stopPropagation();
  contadorArrastre = 0;
  dropzonePdf.classList.remove("arrastrando");
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  await procesarPdfSeleccionado(file);
});

// Evita que soltar el archivo fuera del recuadro haga que el navegador lo abra/navegue.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

function limpiarFormulario() {
  formTitulo.textContent = "Nueva nota de venta";
  document.getElementById("notaId").value = "";
  document.getElementById("fecha").value = hoyISO();
  // El folio real lo asigna la base de datos al guardar (ver schema_folio_secuencial.sql), para
  // que nunca se repita aunque se estén creando notas al mismo tiempo desde otro dispositivo.
  document.getElementById("folioInterno").value = "(se asigna al guardar)";
  document.getElementById("cliente").value = "";
  document.getElementById("rfc").value = "";
  document.getElementById("domicilio").value = "";
  document.getElementById("oi").value = "";
  document.getElementById("folioCompra").value = "";
  document.getElementById("entrega").value = "";
  document.getElementById("placas").value = "";
  document.getElementById("vehiculo").value = "";
  document.getElementById("solicito").value = "";
  document.getElementById("comentarios").value = "";
  ivaPctInput.value = 16;
  calcConIva.value = "";
  recalcularCalculadoraIva();
  itemsBody.innerHTML = "";
  filaItemVacia();
  // No basta con ocultar el label: el <select> se queda con las opciones y la sucursal
  // seleccionada de la nota anterior (aunque esté oculto), y si esta nota nueva no vuelve a tocar
  // ese campo (ej. el cliente no se reconoce al importar), esa selección vieja se queda ahí.
  document.getElementById("labelSelectSucursal").hidden = true;
  selectSucursal.innerHTML = "";
  sugerenciasCliente.hidden = true;
  sugerenciasCliente.innerHTML = "";
  pdfImportMsg.hidden = true;
  pdfImportMsg.textContent = "";
  inputPdfOrden.value = "";
  ordenCompraPendiente = null;
}

function cargarNotaEnFormulario(nota) {
  formTitulo.textContent = "Editar nota de venta";
  document.getElementById("notaId").value = nota.id;
  document.getElementById("fecha").value = nota.fecha;
  document.getElementById("folioInterno").value = nota.folioInterno;
  document.getElementById("cliente").value = nota.cliente;
  document.getElementById("rfc").value = nota.rfc || "";
  document.getElementById("domicilio").value = nota.domicilio || "";
  document.getElementById("oi").value = nota.oi || "";
  document.getElementById("folioCompra").value = nota.folioCompra || "";
  document.getElementById("entrega").value = nota.entrega || "";
  document.getElementById("placas").value = nota.placas || "";
  document.getElementById("vehiculo").value = nota.vehiculo || "";
  document.getElementById("solicito").value = nota.solicito || "";
  document.getElementById("comentarios").value = nota.comentarios || "";
  ivaPctInput.value = nota.ivaPct ?? 16;
  calcConIva.value = "";
  recalcularCalculadoraIva();
  itemsBody.innerHTML = "";
  nota.items.forEach(it => filaItemVacia(it));
  recalcularTotales();
  document.getElementById("labelSelectSucursal").hidden = true;
  selectSucursal.innerHTML = "";
  sugerenciasCliente.hidden = true;
  sugerenciasCliente.innerHTML = "";
  pdfImportMsg.hidden = true;
  pdfImportMsg.textContent = "";
  inputPdfOrden.value = "";
  // Conserva la orden de compra ya adjunta a esta nota, si tiene una; se reemplaza solo si se
  // importa un nuevo archivo mientras se edita.
  ordenCompraPendiente = nota.ordenCompraUrl ? { url: nota.ordenCompraUrl, tipo: nota.ordenCompraTipo, hash: nota.ordenCompraHash } : null;
  irATab("nueva");
}

document.getElementById("btnCancelar").addEventListener("click", () => {
  limpiarFormulario();
  irATab("lista");
});

formNota.addEventListener("submit", async (e) => {
  e.preventDefault();
  const idExistente = document.getElementById("notaId").value;
  const esNueva = !idExistente;

  const items = [...itemsBody.querySelectorAll("tr")].map(tr => ({
    cantidad: Number(tr.querySelector(".it-cant").value) || 0,
    descripcion: tr.querySelector(".it-desc").value.trim().toUpperCase(),
    precioSinIva: Number(tr.querySelector(".it-precio").value) || 0,
  })).filter(it => it.descripcion);

  if (items.length === 0) {
    alert("Agrega al menos una pieza con descripción.");
    return;
  }

  // Candado: si el cliente escrito es uno del catálogo con más de una sucursal activa, no se
  // deja guardar sin dejar claro a cuál corresponde la nota — ni "domicilio" ni "entrega" se
  // llenan solos en ese caso (ver el listener de sugerenciasCliente), así que sin elegir
  // sucursal esos campos se quedarían vacíos o con el domicilio de una entrega anterior.
  // Cuenta como "ya se eligió" tanto el <select> de sucursal como que "entrega" ya traiga el
  // nombre de alguna sucursal real del cliente (ej. detectada sola al importar un PDF).
  const clienteTexto = document.getElementById("cliente").value.trim().toUpperCase();
  const clienteCatalogo = clientes.find(c => (c.razonSocial || c.clave || "").trim().toUpperCase() === clienteTexto);
  const sucursalesDelClienteActual = clienteCatalogo
    ? sucursales.filter(s => s.clienteId === clienteCatalogo.id && s.activa !== false)
    : [];
  if (sucursalesDelClienteActual.length > 1) {
    const entregaTexto = document.getElementById("entrega").value.trim().toUpperCase();
    const yaEligioSucursal = !!selectSucursal.value ||
      sucursalesDelClienteActual.some(s => (s.nombre || "").trim().toUpperCase() === entregaTexto);
    if (!yaEligioSucursal) {
      alert(`"${clienteCatalogo.razonSocial || clienteCatalogo.clave}" tiene varias sucursales registradas — elige a cuál corresponde esta nota antes de guardar.`);
      labelSelectSucursal.hidden = false;
      selectSucursal.innerHTML = `<option value="">Selecciona...</option>` +
        sucursalesDelClienteActual.map(s => `<option value="${s.id}">${s.nombre}${s.municipio ? " — " + s.municipio : ""}</option>`).join("");
      selectSucursal.focus();
      return;
    }
  }

  const existente = !esNueva ? notas.find(n => n.id === idExistente) : null;

  const nota = {
    folioInterno: document.getElementById("folioInterno").value,
    fecha: document.getElementById("fecha").value,
    cliente: document.getElementById("cliente").value.trim().toUpperCase(),
    rfc: document.getElementById("rfc").value.trim().toUpperCase(),
    domicilio: document.getElementById("domicilio").value.trim().toUpperCase(),
    oi: document.getElementById("oi").value.trim().toUpperCase(),
    folioCompra: document.getElementById("folioCompra").value.trim().toUpperCase(),
    entrega: document.getElementById("entrega").value.trim().toUpperCase(),
    placas: document.getElementById("placas").value.trim().toUpperCase(),
    vehiculo: document.getElementById("vehiculo").value.trim().toUpperCase(),
    solicito: document.getElementById("solicito").value.trim().toUpperCase(),
    comentarios: document.getElementById("comentarios").value.trim(),
    items,
    ivaPct: Number(ivaPctInput.value) || 0,
    estatus: existente?.estatus || "pendiente",
    fechaEntrega: existente?.fechaEntrega || null,
    recibioNombre: existente?.recibioNombre || "",
    observacionesEntrega: existente?.observacionesEntrega || "",
    ordenCompraUrl: ordenCompraPendiente?.url || null,
    ordenCompraTipo: ordenCompraPendiente?.tipo || null,
    ordenCompraHash: ordenCompraPendiente?.hash || null,
  };

  const submitBtn = formNota.querySelector("button[type=submit]");
  submitBtn.disabled = true;
  try {
    let notaGuardada;
    if (esNueva) {
      // No se manda folio_interno: lo asigna la base de datos (ver schema_folio_secuencial.sql),
      // así nunca se repite aunque se estén guardando notas al mismo tiempo desde otro celular.
      const { folio_interno, ...rowSinFolio } = notaToRow(nota);
      const row = { ...rowSinFolio, creado_por: sesionActual?.user?.email || null };
      const { data, error } = await sb.from("notas_venta").insert(row).select().single();
      if (error) throw error;
      notaGuardada = rowToNota(data);
    } else {
      const { data, error } = await sb.from("notas_venta").update(notaToRow(nota)).eq("id", idExistente).select().single();
      if (error) throw error;
      notaGuardada = rowToNota(data);
    }
    await cargarNotas();
    limpiarFormulario();
    irATab("lista");
    await imprimirNota(notaGuardada);
  } catch (err) {
    mostrarError("No se pudo guardar la nota: " + err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

// ===================== Impresión =====================
const notaImprimible = document.getElementById("notaImprimible");

// Convierte la primera página de un PDF (por URL) en una imagen, para poder imprimirla igual que
// una foto — mismo mecanismo que ya se usa para leer PDF sin texto (imagen incrustada) con OCR.
async function pdfComoImagenParaImprimir(url) {
  if (!window.pdfjsLib) return null;
  try {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    const resp = await fetch(url);
    const buffer = await resp.arrayBuffer();
    const doc = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    const pagina = await doc.getPage(1);
    const viewport = pagina.getViewport({ scale: 2 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await pagina.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

async function imprimirNota(nota) {
  const { subtotal, iva, total, ivaPct } = totalesDeNota(nota);
  const filas = nota.items.map(it => `
    <tr>
      <td class="centro">${it.cantidad}</td>
      <td>${it.descripcion}</td>
      <td class="num">${money(it.precioSinIva)}</td>
      <td class="num">${money(it.cantidad * it.precioSinIva)}</td>
    </tr>
  `).join("");

  // Los comentarios se meten en el primer renglón vacío disponible (o se agrega uno si ya no
  // queda ninguno) — así quedan como una pieza más de la tabla, sin agregarle un espacio extra a
  // la hoja ni separarse de Subtotal/IVA/TOTAL, que siguen exactamente igual de pegados.
  const comentariosHtml = nota.comentarios ? escapeHtml(nota.comentarios).replace(/\n/g, "<br>") : "";
  const numFilasVacias = Math.max(0, 8 - nota.items.length, comentariosHtml ? 1 : 0);
  const filasVacias = Array.from({ length: numFilasVacias }, (_, i) => `
    <tr><td>&nbsp;</td><td>${i === 0 ? comentariosHtml : ""}</td><td></td><td></td></tr>
  `).join("");

  const qrFolioDataUrl = generarFolioQrDataUrl(nota.folioInterno);

  // Una nota cancelada se puede seguir imprimiendo (para archivo), pero con un aviso bien
  // visible — ya que abajo sale con $0.00, sin esto se vería como un pagaré real por esa
  // cantidad en vez de una nota anulada.
  const avisoCanceladaHtml = nota.cancelada
    ? `<div class="aviso-cancelada">CANCELADA${nota.motivoCancelacion ? " — Motivo: " + escapeHtml(nota.motivoCancelacion) : ""}</div>`
    : "";

  notaImprimible.innerHTML = `
    ${avisoCanceladaHtml}
    <table class="hoja-datos">
      <tr>
        <td colspan="3" rowspan="2" class="titulo-negocio"><img src="logo.png?v=2026-12-03T16-46-53" alt="${escapeHtml(config.business_name)}" class="logo-impreso"></td>
        <td class="celda-label">FOLIO:</td>
        <td colspan="2" class="folio-grande">${nota.folioInterno}</td>
      </tr>
      <tr>
        <td class="celda-label">FECHA:</td>
        <td colspan="1">${fechaLegible(nota.fecha)}</td>
        <td rowspan="3" class="qr-cell">
          ${qrFolioDataUrl
            ? `<img class="folio-qr" src="${qrFolioDataUrl}" alt="Código QR del folio">`
            : `<span class="qr-faltante">sin QR</span>`}
        </td>
      </tr>
      <tr>
        <td class="celda-label">CLIENTE:</td>
        <td colspan="4">${nota.cliente}</td>
      </tr>
      <tr>
        <td class="celda-label">RFC:</td>
        <td colspan="4">${nota.rfc || ""}</td>
      </tr>
      <tr>
        <td class="celda-label">DOMICILIO:</td>
        <td colspan="5">${nota.domicilio || ""}</td>
      </tr>
      <tr>
        <td class="celda-label">ORDEN DE INGRESO:</td>
        <td colspan="2">${nota.oi || ""}</td>
        <td class="celda-label">FOLIO COMPRA</td>
        <td colspan="2">${nota.folioCompra || ""}</td>
      </tr>
      <tr>
        <td class="celda-label">PLACAS</td>
        <td colspan="2">${nota.placas || ""}</td>
        <td class="celda-label">ENTREGA</td>
        <td colspan="2">${nota.entrega || ""}</td>
      </tr>
      <tr>
        <td class="celda-label">VEHÍCULO</td>
        <td colspan="2">${nota.vehiculo || ""}</td>
        <td class="celda-label">SOLICITÓ</td>
        <td colspan="2">${nota.solicito || ""}</td>
      </tr>
    </table>

    <table class="hoja-items">
      <thead>
        <tr>
          <th style="width:70px">CANTIDAD</th>
          <th>DESCRIPCION</th>
          <th style="width:110px">P. UNITARIO</th>
          <th style="width:110px">IMPORTE</th>
        </tr>
      </thead>
      <tbody>
        ${filas}
        ${filasVacias}
        <tr>
          <td colspan="2" style="border:none;text-align:right;">Subtotal</td>
          <td style="border:none"></td>
          <td class="num">${money(subtotal)}</td>
        </tr>
        <tr>
          <td colspan="2" style="border:none;text-align:right;">IVA (${ivaPct}%)</td>
          <td style="border:none"></td>
          <td class="num">${money(iva)}</td>
        </tr>
        <tr>
          <td colspan="2" style="border:none;text-align:right;font-weight:bold">TOTAL</td>
          <td style="border:none"></td>
          <td class="num" style="font-weight:bold">${money(total)}</td>
        </tr>
      </tbody>
    </table>

    <div class="pagare">
      Por el presente pagaré reconozco deber y me obligo a pagar en esta ciudad o en cualquier otra que se me
      requiera de pago a <strong>${config.nombre_legal || config.business_name}</strong> a su orden el día
      ______________ la cantidad de <strong>${money(total)}</strong> de valor recibido en mercancía.
      Este pagaré mercantil está regido por la Ley General de Títulos y Operaciones de Crédito en su artículo 173
      parte final y demás correlativos por no ser pagaré domiciliado.
    </div>

    <div class="firma-box">
      <div class="linea">Firma de quien recibe / Fecha</div>
      <div class="linea">Sello de recepción</div>
    </div>
  `;

  // El QR es una imagen chiquita (unos cuantos KB) ya lista en memoria (data URL, sin red de por
  // medio), así que "decodifica" casi al instante — pero justo al guardar una nota nueva, el
  // navegador está ocupado con otras cosas (guardar en la base de datos, recargar la lista) en el
  // mismo momento en que se imprime sola, y ese "casi al instante" a veces no alcanza a ganarle a
  // window.print(): el QR sale en blanco en esa primera impresión (aunque al reimprimir después,
  // ya en reposo, sí aparece). Por ser tan rápido, esperarlo aquí no obliga a mostrar el botón de
  // dos pasos (eso sigue dependiendo nada más de si hay que bajar la orden de compra).
  const imgQr = notaImprimible.querySelector(".folio-qr");
  if (imgQr) {
    try { await imgQr.decode(); } catch {}
  }

  // El logo también se quedaba sin aparecer en algunas impresiones: antes se le pegaba un
  // "?v=" distinto en cada impresión para forzar que se viera la versión nueva recién subida,
  // pero eso de paso le impedía quedarse en caché del navegador — cada impresión tenía que
  // bajarlo de la red de cero, y si tardaba un poco, window.print() se disparaba antes de que
  // terminara de cargar. Ya con una versión fija (arriba) el navegador lo cachea después de la
  // primera vez, pero igual se espera a que esté listo por si esa primera vez coincide con la
  // impresión.
  const imgLogo = notaImprimible.querySelector(".logo-impreso");
  if (imgLogo) {
    try { await imgLogo.decode(); } catch {}
  }

  // Si la nota se creó importando una orden de compra, se imprime también, en una hoja aparte
  // después de la nota. Esta es la única parte que de verdad necesita esperar algo (bajar el PDF,
  // convertirlo a imagen).
  let esperoAlgo = false;
  if (nota.ordenCompraUrl) {
    let src = null;
    if (nota.ordenCompraTipo === "imagen") src = nota.ordenCompraUrl;
    else if (nota.ordenCompraTipo === "pdf") { esperoAlgo = true; src = await pdfComoImagenParaImprimir(nota.ordenCompraUrl); }
    if (src) {
      notaImprimible.insertAdjacentHTML("beforeend", `
        <div class="orden-compra-pagina">
          <img src="${src}" alt="Orden de compra">
        </div>
      `);
      // Sin esperar a que la imagen termine de decodificarse, window.print() puede dispararse
      // antes de que el navegador la haya pintado, dejando esa hoja en blanco.
      const imgOrden = notaImprimible.querySelector(".orden-compra-pagina img");
      if (imgOrden) {
        esperoAlgo = true;
        try { await imgOrden.decode(); } catch {}
      }
    }
  }

  notaImprimible.style.display = "block";

  if (appAbiertaDesdeIcono()) {
    // Abierta desde el ícono de la pantalla de inicio (modo standalone de iOS): ahí,
    // window.print() no hace nada (limitación del propio iPhone, no se puede arreglar con código).
    // En vez de eso, se arma un PDF de la nota y se ofrece compartirlo — el panel para compartir
    // de iOS sí trae la opción "Imprimir".
    if (navigator.share) {
      await mostrarBotonCompartirPdf(nota);
    } else {
      // iOS viejito sin Web Share API (raro hoy en día): se cae al plan B de copiar el link.
      mostrarAvisoAbrirEnSafari();
    }
  } else if (esperoAlgo && esIOS()) {
    // En iPhone (Safari/WebKit), si window.print() se llama después de cualquier espera
    // ("await"), el navegador ya no lo reconoce como una acción del usuario y lo bloquea en
    // silencio. Como aquí sí hubo que esperar (leer la orden de compra), se muestra un botón para
    // que el toque que dispare window.print() sea uno nuevo, sin ninguna espera de por medio.
    // Esto es una limitación puntual de iOS — en cualquier otro navegador (computadora, Android)
    // imprimir después de un await funciona normal, así que ahí no hace falta este paso extra:
    // antes se mostraba igual en todos lados, y ese botón se podía quedar pegado en pantalla
    // (con los datos de la nota anterior) si no se le daba clic antes de imprimir otra nota.
    mostrarBotonImprimirAhora();
  } else {
    // No hubo que esperar nada (o si lo hubo, no estamos en iOS, donde sí haría falta el paso
    // extra): se puede imprimir directo, sin el botón de en medio.
    imprimirYOcultar();
  }
}

// Comprobante imprimible de una devolución parcial — reusa la misma hoja (#notaImprimible) y el
// mismo estilo que la nota, pero con las piezas devueltas nada más y un espacio para que el
// cliente la firme de recibido. A diferencia de imprimirNota, aquí nunca hay que esperar nada
// (no trae PDF/QR de por medio), así que no hace falta el botón de dos pasos de iOS — solo el
// caso de la app abierta desde el ícono de inicio, donde no hay forma de imprimir directo.
async function imprimirDevolucion(nota, devolucion) {
  const totalDevuelto = (devolucion.items || []).reduce((acc, it) => acc + (Number(it.cantidad) || 0) * (Number(it.precioSinIva) || 0), 0);
  const filas = (devolucion.items || []).map(it => `
    <tr>
      <td class="centro">${it.cantidad}</td>
      <td>${escapeHtml(it.descripcion)}</td>
      <td class="num">${money(it.precioSinIva)}</td>
      <td class="num">${money(it.cantidad * it.precioSinIva)}</td>
    </tr>
  `).join("");

  notaImprimible.innerHTML = `
    <div class="aviso-devolucion">NOTA DE DEVOLUCIÓN</div>
    <table class="hoja-datos">
      <tr>
        <td colspan="3" rowspan="2" class="titulo-negocio"><img src="logo.png?v=2026-12-03T16-46-53" alt="${escapeHtml(config.business_name)}" class="logo-impreso"></td>
        <td class="celda-label">NOTA ORIGINAL:</td>
        <td colspan="2" class="folio-grande">${nota.folioInterno}</td>
      </tr>
      <tr>
        <td class="celda-label">FECHA:</td>
        <td colspan="2">${fechaLegible(devolucion.fecha)}</td>
      </tr>
      <tr>
        <td class="celda-label">CLIENTE:</td>
        <td colspan="5">${nota.cliente}</td>
      </tr>
      <tr>
        <td class="celda-label">ORDEN DE INGRESO:</td>
        <td colspan="2">${nota.oi || ""}</td>
        <td class="celda-label">FOLIO COMPRA</td>
        <td colspan="2">${nota.folioCompra || ""}</td>
      </tr>
      <tr>
        <td class="celda-label">PLACAS</td>
        <td colspan="2">${nota.placas || ""}</td>
        <td class="celda-label">VEHÍCULO</td>
        <td colspan="2">${nota.vehiculo || ""}</td>
      </tr>
      <tr>
        <td class="celda-label">MOTIVO:</td>
        <td colspan="5">${escapeHtml(devolucion.motivo || "")}</td>
      </tr>
    </table>

    <table class="hoja-items">
      <thead>
        <tr>
          <th style="width:70px">CANTIDAD</th>
          <th>DESCRIPCION</th>
          <th style="width:110px">P. UNITARIO</th>
          <th style="width:110px">IMPORTE</th>
        </tr>
      </thead>
      <tbody>
        ${filas}
        <tr>
          <td colspan="2" style="border:none;text-align:right;font-weight:bold">TOTAL DEVUELTO</td>
          <td style="border:none"></td>
          <td class="num" style="font-weight:bold">${money(totalDevuelto)}</td>
        </tr>
      </tbody>
    </table>

    <div class="firma-box">
      <div class="linea">Firma de quien devuelve / Fecha</div>
      <div class="linea">Firma de quien recibe</div>
    </div>
  `;

  const imgLogo = notaImprimible.querySelector(".logo-impreso");
  if (imgLogo) {
    try { await imgLogo.decode(); } catch {}
  }

  notaImprimible.style.display = "block";
  if (appAbiertaDesdeIcono()) {
    mostrarAvisoAbrirEnSafari();
  } else {
    imprimirYOcultar();
  }
}

// Arma el Excel que pide el sistema de facturación (Contalink), con la misma plantilla de 3
// hojas que ya usa el negocio para subir piezas a facturar a mano: "Plantilla" (los renglones),
// "Productos" e "Impuestos" (catálogos fijos, se dejan igual que la plantilla original para que
// siga sirviendo el menú desplegable de Excel al editarlo). Descuento/Impuesto se dejan en blanco
// (Descuento) o con "IVA 16%" por default (Impuesto, el caso de casi todas las piezas) — ambos
// quedan como cualquier otro campo de Excel, por si alguna pieza necesita algo distinto.
// Concepto se adivina por palabras clave en la descripción de la pieza (sin el vehículo pegado,
// que no debe afectar la clasificación): "ILUMINACION" para faros/calaveras/cuartos, y
// "REFACCION" para cualquier otra — los únicos dos que pidió usar el negocio.
function conceptoDePieza(descripcion) {
  return /calavera|faro|cuarto/i.test(descripcion || "") ? "ILUMINACION" : "REFACCION";
}

// Arma la Descripción de un renglón del Excel de facturación: la pieza, el vehículo, la orden de
// ingreso y el folio de compra de la nota, pegados sin etiqueta — cada dato se agrega solo si la
// nota lo trae; si no, simplemente no aparece (sin dejar un hueco en blanco en medio del texto).
function descripcionFacturacion(descripcionPieza, nota) {
  return [descripcionPieza, nota.vehiculo, nota.oi, nota.folioCompra].filter(Boolean).join(" ");
}

// Arma el libro de 3 hojas (Plantilla/Productos/Impuestos) a partir de renglones ya resueltos a
// {cantidad, concepto, descripcion, precio} — lo usan tanto el botón 🧾 de una sola nota como el
// export masivo de Empresa (varias notas de un cliente, vía Estado de cuenta), para no duplicar
// el formato entre los dos.
function construirLibroFacturacion(filas) {
  const encabezados = ["Cantidad", "Concepto", "Descripción", "Precio", "Descuento", "Impuesto"];
  const filasHoja = filas.map(f => [f.cantidad, f.concepto, f.descripcion, f.precio, "", "IVA 16%"]);
  const hojaPlantilla = XLSX.utils.aoa_to_sheet([encabezados, ...filasHoja]);
  hojaPlantilla["!cols"] = [{ wch: 10 }, { wch: 14 }, { wch: 45 }, { wch: 12 }, { wch: 12 }, { wch: 14 }];

  const hojaProductos = XLSX.utils.aoa_to_sheet([["ILUMINACION"], ["REFACCION"], ["SUSPENCION"]]);
  const hojaImpuestos = XLSX.utils.aoa_to_sheet([
    ["Honorarios RESICO - IVA 16%, Ret. IVA 10.66%, Ret. ISR 1.25%"],
    ["IVA 0%"],
    ["IVA 16%"],
    ["IVA 16%, Ret. IVA 10.6667%, Ret. ISR 10%"],
    ["IVA Exento"],
    ["NO OBJETO DE IMPUESTOS"],
  ]);

  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hojaPlantilla, "Plantilla");
  XLSX.utils.book_append_sheet(libro, hojaProductos, "Productos");
  XLSX.utils.book_append_sheet(libro, hojaImpuestos, "Impuestos");
  return libro;
}

function exportarExcelFacturacion(nota) {
  if (!window.XLSX) { alert("No se pudo cargar el componente de Excel. Revisa tu conexión e intenta de nuevo."); return; }
  // Las piezas ya devueltas (total o parcialmente) no se facturan — se descuentan igual que ya
  // se descuenta su importe del total de la nota (ver totalesDeNota / cantidadesYaDevueltas).
  const yaDevueltas = cantidadesYaDevueltas(nota);
  const filas = nota.items
    .map((it, i) => ({ ...it, cantidad: Math.max(0, (Number(it.cantidad) || 0) - (yaDevueltas[i] || 0)) }))
    .filter(it => it.cantidad > 0)
    .map(it => ({
      cantidad: it.cantidad,
      concepto: conceptoDePieza(it.descripcion),
      descripcion: descripcionFacturacion(it.descripcion, nota),
      precio: it.precioSinIva,
    }));
  if (filas.length === 0) { alert("Todas las piezas de esta nota ya se devolvieron — no hay nada que facturar."); return; }
  XLSX.writeFile(construirLibroFacturacion(filas), `facturacion-${nota.folioInterno}.xlsx`);
}

// La app corriendo "instalada" desde el ícono que se agrega a la pantalla de inicio (modo
// standalone de iOS). Ahí Safari no muestra su propia interfaz, así que window.print() no tiene
// forma de mostrar nada y no hace nada (aunque se llame igual de "en caliente" que en una pestaña
// normal) — es una limitación del sistema operativo, documentada por Apple, sin workaround en JS.
function appAbiertaDesdeIcono() {
  return window.navigator.standalone === true;
}

// Detecta iPhone/iPad (iPadOS se identifica como "MacIntel" pero con pantalla táctil, a
// diferencia de una Mac de verdad). Sirve para limitar el paso extra de "Toca aquí para
// imprimir" solo a donde de verdad hace falta (ver mostrarBotonImprimirAhora).
function esIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

// Baja una imagen (por URL remota, blob: o data:) y la vuelve a dibujar en un <canvas> propio,
// para tener siempre un data URL "limpio" (sin importar si la imagen original venía de un origen
// distinto, como Supabase Storage) — necesario para poder meterla a un PDF sin que el navegador
// lo bloquee por seguridad (canvas "contaminado" por CORS).
async function imagenUrlADataUrl(url) {
  const resp = await fetch(url);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  return { dataUrl: canvas.toDataURL("image/jpeg", 0.92), width: bitmap.width, height: bitmap.height };
}

// Mete una imagen en la página actual del PDF, ya escalada para que quepa completa dentro de la
// hoja tamaño carta (con un margen chico) sin deformarse, centrada de lado a lado y pegada arriba
// (igual que sale la nota impresa de verdad, no a la mitad de la hoja). Sin este ajuste, una
// página con las dimensiones exactas en píxeles de una foto de celular (ej. 1320x2868) sale
// gigante (más de 18 x 39 pulgadas si se toma 1px = 1pt) y se ve recortada/rara al verla o
// imprimirla.
function agregarImagenAjustadaAPagina(pdf, dataUrl, anchoPx, altoPx) {
  const margen = 20;
  const anchoHoja = pdf.internal.pageSize.getWidth() - margen * 2;
  const altoHoja = pdf.internal.pageSize.getHeight() - margen * 2;
  const escala = Math.min(anchoHoja / anchoPx, altoHoja / altoPx);
  const anchoFinal = anchoPx * escala;
  const altoFinal = altoPx * escala;
  const x = (pdf.internal.pageSize.getWidth() - anchoFinal) / 2;
  pdf.addImage(dataUrl, "JPEG", x, margen, anchoFinal, altoFinal);
}

// Arma un PDF con el mismo contenido que se manda a imprimir: una "foto" (con html2canvas) de la
// hoja de la nota como primera página y, si trae orden de compra adjunta, esa imagen como segunda
// página — así el PDF se ve igual que la nota impresa en papel, firma y sello incluidos. Ambas
// páginas usan tamaño carta fijo (el mismo papel de siempre), con la imagen ajustada para caber
// completa, en vez de que la página tome el tamaño en píxeles de la imagen.
async function generarPdfDeNota(nota) {
  if (!window.html2canvas) throw new Error("No se pudo cargar el generador de PDF (html2canvas).");
  if (!window.jspdf) throw new Error("No se pudo cargar el generador de PDF (jsPDF).");
  const { jsPDF } = window.jspdf;

  const ordenDiv = notaImprimible.querySelector(".orden-compra-pagina");
  const imgOrdenEl = ordenDiv ? ordenDiv.querySelector("img") : null;
  if (ordenDiv) ordenDiv.style.display = "none"; // que no salga en la foto de la hoja de la nota

  // windowWidth fuerza que se dibuje como si la pantalla fuera ancha (de compu), no del ancho
  // real del celular: notaImprimible no tiene un ancho fijo, así que en un iPhone angosto la
  // tabla se reacomoda distinto (las descripciones largas se parten en 3-4 líneas) y queda mucho
  // menos compacta que la nota impresa de verdad, que sí usa un ancho de página normal.
  const canvasNota = await window.html2canvas(notaImprimible, {
    scale: 2,
    backgroundColor: "#ffffff",
    windowWidth: 1000,
    windowHeight: 1400,
  });

  if (ordenDiv) ordenDiv.style.display = "";

  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  agregarImagenAjustadaAPagina(pdf, canvasNota.toDataURL("image/jpeg", 0.92), canvasNota.width, canvasNota.height);

  if (imgOrdenEl) {
    const { dataUrl, width, height } = await imagenUrlADataUrl(imgOrdenEl.src);
    pdf.addPage("letter", width > height ? "landscape" : "portrait");
    agregarImagenAjustadaAPagina(pdf, dataUrl, width, height);
  }

  return pdf.output("blob");
}

// Cuando la app está abierta desde el ícono de la pantalla de inicio, se arma el PDF de la nota
// por adelantado (todo lo que tarda: la foto de la hoja, bajar la orden de compra) y, ya listo, se
// muestra un botón. Adentro de su "click" se llama a navigator.share() de inmediato, sin ningún
// "await" de por medio — igual que con window.print(), si se llama después de esperar algo, iOS ya
// no lo reconoce como una acción del usuario y lo bloquea en silencio.
async function mostrarBotonCompartirPdf(nota) {
  let btn = document.getElementById("btnCompartirPdf");
  if (!btn) {
    btn = document.createElement("button");
    btn.id = "btnCompartirPdf";
    btn.type = "button";
    btn.className = "no-print btn-flotante-imprimir";
    document.body.appendChild(btn);
  }
  btn.textContent = "Preparando PDF...";
  btn.disabled = true;
  btn.hidden = false;

  let archivo;
  try {
    const blob = await generarPdfDeNota(nota);
    archivo = new File([blob], `Nota ${nota.folioInterno}.pdf`, { type: "application/pdf" });
  } catch {
    // No se pudo armar el PDF (falló alguna librería al cargar, etc.): se cae al plan B.
    btn.hidden = true;
    mostrarAvisoAbrirEnSafari();
    return;
  }

  btn.textContent = "📤 Toca aquí para compartir/imprimir";
  btn.disabled = false;
  btn.onclick = async () => {
    if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
      try {
        await navigator.share({ files: [archivo], title: archivo.name });
      } catch (err) {
        if (err?.name === "AbortError") { ocultarVistaImpresion(); }
        // Cualquier otro error: se deja el botón visible para que lo vuelva a intentar.
        return;
      }
    } else {
      // Sin soporte para compartir archivos: se descarga el PDF, para verlo/imprimirlo desde
      // la app de Archivos.
      const url = URL.createObjectURL(archivo);
      const a = document.createElement("a");
      a.href = url;
      a.download = archivo.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    ocultarVistaImpresion();
  };
}

// Manda a imprimir y, un momento después, oculta la hoja. La espera antes de ocultarla es
// necesaria: si se oculta de inmediato, el navegador (sobre todo en el celular) puede no alcanzar
// a capturar el contenido para el diálogo de impresión, y no pasa nada.
function imprimirYOcultar() {
  window.print();
  setTimeout(ocultarVistaImpresion, 300);
}

function ocultarVistaImpresion() {
  notaImprimible.style.display = "none";
  const btn = document.getElementById("btnImprimirAhora");
  if (btn) btn.hidden = true;
  const btnCompartir = document.getElementById("btnCompartirPdf");
  if (btnCompartir) btnCompartir.hidden = true;
  const avisoSafari = document.getElementById("avisoSafariOverlay");
  if (avisoSafari) avisoSafari.hidden = true;
}

function mostrarBotonImprimirAhora() {
  let btn = document.getElementById("btnImprimirAhora");
  if (!btn) {
    btn = document.createElement("button");
    btn.id = "btnImprimirAhora";
    btn.type = "button";
    btn.className = "no-print btn-flotante-imprimir";
    btn.textContent = "🖨️ Toca aquí para imprimir";
    // Sin ningún "await" antes de imprimirYOcultar(): es justo lo que evita que iOS lo bloquee.
    btn.addEventListener("click", imprimirYOcultar);
    document.body.appendChild(btn);
  }
  btn.hidden = false;
}

// Cuando la app está abierta desde el ícono de la pantalla de inicio, no hay forma de imprimir
// ahí mismo (ver appAbiertaDesdeIcono). Intentar abrir Safari solo (window.open) no es confiable
// en iOS — en la práctica, muchas veces no abre nada y no queda ninguna señal de qué pasó. Por
// eso se muestran instrucciones claras y un botón para copiar el link, en vez de un solo toque
// que puede parecer que no hizo nada.
function mostrarAvisoAbrirEnSafari() {
  let overlay = document.getElementById("avisoSafariOverlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "avisoSafariOverlay";
    overlay.className = "no-print aviso-safari-overlay";
    overlay.innerHTML = `
      <div class="aviso-safari-caja">
        <h3>📱 No se puede imprimir desde aquí</h3>
        <p>Es una limitación del iPhone: el ícono de la pantalla de inicio no deja abrir el diálogo de
        impresión. Para imprimir esta nota:</p>
        <ol>
          <li>Toca "Copiar link"</li>
          <li>Abre <strong>Safari</strong> (el ícono de la brújula azul)</li>
          <li>Pega el link en la barra de arriba y entra</li>
          <li>Ahí sí va a poder imprimir</li>
        </ol>
        <div class="aviso-safari-botones">
          <button type="button" class="btn-copiar" id="btnCopiarLinkSafari">📋 Copiar link</button>
          <button type="button" class="btn-cerrar" id="btnCerrarAvisoSafari">Cerrar</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector("#btnCopiarLinkSafari").addEventListener("click", async (e) => {
      const boton = e.currentTarget;
      try {
        await navigator.clipboard.writeText(window.location.href);
        boton.textContent = "✅ Link copiado";
        setTimeout(() => { boton.textContent = "📋 Copiar link"; }, 2000);
      } catch {
        boton.textContent = "No se pudo copiar";
      }
    });
    overlay.querySelector("#btnCerrarAvisoSafari").addEventListener("click", ocultarVistaImpresion);
  }
  navigator.clipboard?.writeText(window.location.href).catch(() => {});
  overlay.hidden = false;
}

// ===================== Entregas =====================
const entregasPendientes = document.getElementById("entregasPendientes");
const buscarEntregas = document.getElementById("buscarEntregas");
const modalEntrega = document.getElementById("modalEntrega");
const formEntrega = document.getElementById("formEntrega");

function renderEntregas() {
  // Una nota cancelada no se debe poder "entregar" aunque haya quedado con estatus pendiente de
  // antes de cancelarse (cancelar no le toca el estatus, ver btn "cancelar" en listaBody).
  const q = (buscarEntregas.value || "").toLowerCase();
  const pendientes = notas
    .filter(n => n.estatus === "pendiente" && !n.cancelada)
    .filter(n => !q || buscableDeNota(n).includes(q));

  if (pendientes.length === 0) {
    entregasPendientes.innerHTML = q
      ? `<p class="vacio">Ninguna nota pendiente coincide con "${escapeHtml(buscarEntregas.value)}".</p>`
      : `<p class="vacio">No hay notas pendientes de entrega. 🎉</p>`;
    return;
  }

  entregasPendientes.innerHTML = pendientes.map(nota => {
    const { total } = totalesDeNota(nota);
    return `
      <div class="tarjeta-entrega">
        <div class="info">
          <strong>${nota.folioInterno} — ${nota.cliente}${nota.domicilio ? " (" + nota.domicilio + ")" : ""}</strong>
          <span>Orden de ingreso: ${nota.oi || "-"} · Placas: ${nota.placas || "-"} · Total: ${money(total)} · Entrega en: ${nota.entrega || "-"}</span>
        </div>
        <div>
          <button class="btn-secundario" data-accion="imprimir" data-id="${nota.id}">Imprimir</button>
          ${nota.ordenCompraUrl ? `<button class="btn-secundario" data-accion="ver-orden-compra" data-id="${nota.id}">Ver orden de compra</button>` : ""}
          <button class="btn-primario" data-accion="marcar-entregada" data-id="${nota.id}">Marcar entregada</button>
        </div>
      </div>
    `;
  }).join("");
}
buscarEntregas.addEventListener("input", renderEntregas);

entregasPendientes.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-accion]");
  if (!btn) return;
  const id = btn.dataset.id;
  const nota = notas.find(n => n.id === id);
  if (!nota) return;
  if (btn.dataset.accion === "imprimir") await imprimirNota(nota);
  if (btn.dataset.accion === "ver-orden-compra") window.open(nota.ordenCompraUrl, "_blank");
  if (btn.dataset.accion === "marcar-entregada") {
    document.getElementById("entregaNotaId").value = id;
    document.getElementById("fechaEntrega").value = hoyISO();
    document.getElementById("recibioNombre").value = "";
    document.getElementById("observacionesEntrega").value = "";
    modalEntrega.hidden = false;
  }
});

document.getElementById("btnCancelarEntrega").addEventListener("click", () => { modalEntrega.hidden = true; });

formEntrega.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("entregaNotaId").value;
  const { error } = await sb.from("notas_venta").update({
    estatus: "entregada",
    fecha_entrega: document.getElementById("fechaEntrega").value,
    recibio_nombre: document.getElementById("recibioNombre").value.trim(),
    observaciones_entrega: document.getElementById("observacionesEntrega").value.trim(),
  }).eq("id", id);
  if (error) { mostrarError("No se pudo registrar la entrega: " + error.message); return; }
  modalEntrega.hidden = true;
  await cargarNotas();
});

// Busca, dentro del texto leído por OCR de una foto, un folio con el formato NV-0000 (tolerante
// a que el OCR confunda la V por U o se salte el guion) y devuelve la nota que le corresponda.
function buscarNotaPorFolioEnTexto(lineas) {
  const texto = lineas.join(" ").toUpperCase();
  const candidatos = [...texto.matchAll(/\bN[VU][\s-]{0,3}0*(\d{2,6})\b/g)].map(m => parseInt(m[1], 10));
  for (const num of candidatos) {
    const nota = notas.find(n => parseInt((n.folioInterno || "").replace(/\D/g, ""), 10) === num);
    if (nota) return nota;
  }
  return null;
}

// ===================== Evidencia de entrega (general) =====================
// Un solo botón, visible en cualquier pantalla: al subir la foto de una nota ya firmada, la app
// lee sola el folio (impreso en la hoja) y la empareja con la nota correspondiente, en vez de
// tener que buscarla primero en la lista de Entregas.
const btnSubirEvidencia = document.getElementById("btnSubirEvidencia");
const inputEvidenciaGeneral = document.getElementById("inputEvidenciaGeneral");

btnSubirEvidencia.addEventListener("click", () => inputEvidenciaGeneral.click());

inputEvidenciaGeneral.addEventListener("change", async () => {
  const archivos = Array.from(inputEvidenciaGeneral.files || []);
  inputEvidenciaGeneral.value = "";
  if (archivos.length) await procesarEvidenciasGeneral(archivos);
});

// Procesa una o varias fotos, una tras otra (para no saturar el navegador con varios OCR a la
// vez), y al final da un resumen de todas. Con una sola foto se pregunta a mano si no se pudo leer
// el folio o si la nota ya estaba entregada; con varias, eso interrumpiría la carga en lote, así
// que esos casos solo se listan en el resumen para revisarlos después.
async function procesarEvidenciasGeneral(archivos) {
  if (!window.jsQR && !window.Tesseract) {
    mostrarError("No se pudo cargar el lector de folios (QR/OCR). Revisa tu conexión a internet y recarga la página.");
    return;
  }
  const interactivo = archivos.length === 1;
  const textoOriginal = btnSubirEvidencia.textContent;
  btnSubirEvidencia.disabled = true;

  const exitosas = [];
  const sinFolio = [];
  const errores = [];

  try {
    for (let i = 0; i < archivos.length; i++) {
      const file = archivos[i];
      const prefijo = archivos.length > 1 ? `Foto ${i + 1}/${archivos.length}: ` : "";
      try {
        btnSubirEvidencia.textContent = `${prefijo}leyendo folio…`;
        // 1) QR (rápido y muy confiable): solo las notas impresas después de este cambio lo
        // traen, así que si no aparece se sigue de largo con OCR como respaldo.
        let nota = null;
        const folioQr = await leerFolioDeQr(file).catch(() => null);
        if (folioQr) nota = buscarNotaPorFolioEnTexto([folioQr]);

        // 2) OCR de la esquina superior derecha (donde va el folio, grande y solo): más rápido
        // y bastante más confiable que leer la nota completa.
        if (!nota) {
          try {
            const recorte = await recortarEsquinaSuperiorDerecha(file);
            if (recorte) nota = buscarNotaPorFolioEnTexto(await ejecutarOcr(recorte, "6"));
          } catch {
            // Si el recorte falla (ej. formato de imagen no soportado), se sigue con la imagen completa.
          }
        }
        // 3) OCR de la imagen completa, como último respaldo.
        if (!nota) {
          const lineas = await ejecutarOcr(file, null, (pct) => { btnSubirEvidencia.textContent = `${prefijo}leyendo folio… ${pct}%`; });
          nota = buscarNotaPorFolioEnTexto(lineas);
        }

        if (!nota && interactivo) {
          const folioTecleado = prompt("No se pudo leer el folio en la foto. Escríbelo (ej. NV-0007) para buscar la nota:");
          if (folioTecleado) {
            const num = parseInt(folioTecleado.replace(/\D/g, ""), 10);
            nota = notas.find(n => parseInt((n.folioInterno || "").replace(/\D/g, ""), 10) === num);
          }
        }
        if (!nota) {
          sinFolio.push(file.name || `foto ${i + 1}`);
          continue;
        }

        // Con una sola foto sí hay tiempo de confirmar antes de marcarla — esto es lo que
        // detiene un folio mal leído (o mal tecleado a mano arriba) antes de marcar como
        // entregada una nota equivocada y reemplazar su evidencia. En lote no se pregunta nada
        // (interrumpiría la carga de varias fotos seguidas), así que ahí sigue siendo más
        // importante revisar después los casos que queden en "sin folio" o con error.
        if (interactivo) {
          const avisoYaEntregada = nota.estatus === "entregada"
            ? " Ya estaba marcada como entregada — se reemplazaría su foto de evidencia."
            : "";
          if (!confirm(`¿Esta foto es de la nota ${nota.folioInterno} — ${nota.cliente}${nota.vehiculo ? " — " + nota.vehiculo : ""}?${avisoYaEntregada}`)) continue;
        }

        btnSubirEvidencia.textContent = `${prefijo}subiendo foto…`;
        const resultado = await subirEvidenciaEntrega(file);
        if (!resultado.ok) { errores.push(`${nota.folioInterno}: ${resultado.error}`); continue; }

        const { error } = await sb.from("notas_venta").update({
          estatus: "entregada",
          fecha_entrega: nota.fechaEntrega || hoyISO(),
          evidencia_entrega_url: resultado.url,
        }).eq("id", nota.id);
        if (error) { errores.push(`${nota.folioInterno}: ${error.message}`); continue; }

        exitosas.push(`${nota.folioInterno} (${nota.cliente})`);
      } catch (err) {
        errores.push(`${prefijo || "Foto: "}${err.message}`);
      }
    }
  } finally {
    btnSubirEvidencia.disabled = false;
    btnSubirEvidencia.textContent = textoOriginal;
  }

  if (exitosas.length) await cargarNotas();

  const partes = [];
  if (exitosas.length) partes.push(`✅ Marcadas como entregadas:\n${exitosas.join("\n")}`);
  if (sinFolio.length) partes.push(`⚠️ No se pudo leer el folio en:\n${sinFolio.join("\n")}\n(Súbelas de nuevo, de una en una, para escribir el folio a mano.)`);
  if (errores.length) partes.push(`❌ Con error:\n${errores.join("\n")}`);
  if (partes.length) alert(partes.join("\n\n"));
}

// ===================== Clientes =====================
let clientes = [];

function clienteToRow(c) {
  return {
    clave: c.clave,
    razon_social: c.razonSocial,
    rfc: c.rfc,
    regimen_fiscal: c.regimenFiscal,
    metodo_pago: c.metodoPago,
    uso_cfdi: c.usoCfdi,
    forma_pago: c.formaPago,
    correo: c.correo,
    codigo_postal: c.codigoPostal,
    pais_residencia: c.paisResidencia,
    calle: c.calle,
    numero_exterior: c.numeroExterior,
    numero_interior: c.numeroInterior,
    colonia: c.colonia,
    municipio: c.municipio,
    estado: c.estado,
    alta_pos: c.altaPos,
    activo: c.activo,
    telefono: c.telefono,
    google_sheet_id: c.googleSheetId,
  };
}
function rowToCliente(row) {
  return {
    id: row.id,
    clave: row.clave,
    razonSocial: row.razon_social,
    rfc: row.rfc,
    regimenFiscal: row.regimen_fiscal,
    metodoPago: row.metodo_pago,
    usoCfdi: row.uso_cfdi,
    formaPago: row.forma_pago,
    correo: row.correo,
    codigoPostal: row.codigo_postal,
    paisResidencia: row.pais_residencia,
    calle: row.calle,
    numeroExterior: row.numero_exterior,
    numeroInterior: row.numero_interior,
    colonia: row.colonia,
    municipio: row.municipio,
    estado: row.estado,
    altaPos: row.alta_pos,
    activo: row.activo,
    telefono: row.telefono,
    googleSheetId: row.google_sheet_id,
  };
}

async function cargarClientes() {
  const { data, error } = await sb.from("clientes").select("*").order("razon_social", { ascending: true });
  if (error) {
    mostrarError("No se pudieron cargar los clientes: " + error.message);
    return;
  }
  clientes = (data || []).map(rowToCliente);
  renderClientes();
}

// ===================== Empresa (resumen visual por cliente) =====================
const empresaStats = document.getElementById("empresaStats");
const empresaChart = document.getElementById("empresaChart");
const empresaTabla = document.getElementById("empresaTabla");
const empresaTablaBody = document.getElementById("empresaTablaBody");
const empresaVacio = document.getElementById("empresaVacio");
const btnEmpresaVista = document.getElementById("btnEmpresaVista");
const filtroMesEmpresaBtn = document.getElementById("filtroMesEmpresaBtn");
const filtroMesEmpresaMenu = document.getElementById("filtroMesEmpresaMenu");

let vistaTablaEmpresa = false;
btnEmpresaVista.addEventListener("click", () => {
  vistaTablaEmpresa = !vistaTablaEmpresa;
  btnEmpresaVista.textContent = vistaTablaEmpresa ? "Ver gráfica" : "Ver tabla";
  renderEmpresa();
});

// Filtro de mes de Empresa: a diferencia del resto de los filtros de mes de la app (un <select>
// normal, un solo mes a la vez), aquí se puede marcar más de uno (ej. comparar Septiembre +
// Octubre juntos) — por eso es un menú de casillas propio en vez de llenarFiltroMes(). Un
// conjunto vacío significa "todos los meses" (la opción de default).
const mesesSeleccionadosEmpresa = new Set();

function etiquetaMes(ym) {
  const [anio, mes] = ym.split("-");
  return `${NOMBRES_MES[Number(mes) - 1]} ${anio}`;
}

function llenarFiltroMesEmpresa() {
  const meses = [...new Set(notas.map(n => (n.fecha || "").slice(0, 7)).filter(Boolean))]
    .sort()
    .reverse();
  // Si un mes marcado ya no tiene ninguna nota (ej. se borró), se quita solo de la selección —
  // igual que ya hacía el <select> normal al perder la opción elegida.
  [...mesesSeleccionadosEmpresa].forEach(ym => { if (!meses.includes(ym)) mesesSeleccionadosEmpresa.delete(ym); });

  filtroMesEmpresaMenu.innerHTML = `
    <label class="multi-mes-opcion multi-mes-todos">
      <input type="checkbox" data-todos ${mesesSeleccionadosEmpresa.size === 0 ? "checked" : ""}> Todos los meses
    </label>
    ${meses.map(ym => `
      <label class="multi-mes-opcion">
        <input type="checkbox" value="${ym}" ${mesesSeleccionadosEmpresa.has(ym) ? "checked" : ""}> ${etiquetaMes(ym)}
      </label>
    `).join("")}
  `;

  if (mesesSeleccionadosEmpresa.size === 0) {
    filtroMesEmpresaBtn.textContent = "Todos los meses ▾";
  } else if (mesesSeleccionadosEmpresa.size === 1) {
    filtroMesEmpresaBtn.textContent = `${etiquetaMes([...mesesSeleccionadosEmpresa][0])} ▾`;
  } else {
    filtroMesEmpresaBtn.textContent = `${mesesSeleccionadosEmpresa.size} meses seleccionados ▾`;
  }
}

filtroMesEmpresaBtn.addEventListener("click", () => {
  filtroMesEmpresaMenu.hidden = !filtroMesEmpresaMenu.hidden;
});
document.addEventListener("click", (e) => {
  if (!filtroMesEmpresaMenu.hidden && !e.target.closest("#filtroMesEmpresaWrap")) {
    filtroMesEmpresaMenu.hidden = true;
  }
});
filtroMesEmpresaMenu.addEventListener("change", (e) => {
  const input = e.target;
  if (input.dataset.todos !== undefined) {
    if (input.checked) mesesSeleccionadosEmpresa.clear();
  } else if (input.checked) {
    mesesSeleccionadosEmpresa.add(input.value);
  } else {
    mesesSeleccionadosEmpresa.delete(input.value);
  }
  llenarFiltroMesEmpresa();
  renderEmpresa();
});

function renderEmpresa() {
  llenarFiltroMesEmpresa();
  const notasFiltradas = mesesSeleccionadosEmpresa.size === 0
    ? notas
    : notas.filter(n => mesesSeleccionadosEmpresa.has((n.fecha || "").slice(0, 7)));

  const grupos = new Map();
  // Pagado/por cobrar es un corte aparte de entregado/pendiente: una nota puede estar entregada
  // y sin pagar, o pagada por adelantado sin haberse entregado — son dos preguntas distintas
  // ("¿ya se la llevó?" vs "¿ya me pagó?"), así que se cuentan por separado, tanto en el total
  // general como por cliente (para la tabla).
  notasFiltradas.forEach(nota => {
    const clave = nota.cliente || "(Sin cliente)";
    if (!grupos.has(clave)) grupos.set(clave, { entregado: 0, pendiente: 0, pagado: 0, porCobrar: 0 });
    const g = grupos.get(clave);
    const { total } = totalesDeNota(nota); // ya incluye IVA
    if (nota.estatus === "entregada") g.entregado += total;
    else g.pendiente += total;
    if (nota.pagado) g.pagado += total;
    else g.porCobrar += total;
  });

  const filas = [...grupos.entries()]
    .map(([cliente, g]) => ({ cliente, ...g, total: g.entregado + g.pendiente }))
    .sort((a, b) => b.total - a.total);

  const totalEntregado = filas.reduce((s, f) => s + f.entregado, 0);
  const totalPendiente = filas.reduce((s, f) => s + f.pendiente, 0);
  const totalPagado = filas.reduce((s, f) => s + f.pagado, 0);
  const totalPorCobrar = filas.reduce((s, f) => s + f.porCobrar, 0);

  empresaStats.innerHTML = `
    <div class="empresa-stat">
      <div class="valor">${money(totalEntregado + totalPendiente)}</div>
      <div class="etiqueta">Ventas totales (con IVA)</div>
    </div>
    <div class="empresa-stat entregadas">
      <div class="valor">${money(totalEntregado)}</div>
      <div class="etiqueta">Entregado</div>
    </div>
    <div class="empresa-stat pendientes">
      <div class="valor">${money(totalPendiente)}</div>
      <div class="etiqueta">Pendiente</div>
    </div>
    <div class="empresa-stat pagado">
      <div class="valor">${money(totalPagado)}</div>
      <div class="etiqueta">Pagado</div>
    </div>
    <div class="empresa-stat por-cobrar">
      <div class="valor">${money(totalPorCobrar)}</div>
      <div class="etiqueta">Por cobrar</div>
    </div>
  `;

  empresaVacio.hidden = filas.length !== 0;
  empresaChart.hidden = filas.length === 0 || vistaTablaEmpresa;
  empresaTabla.hidden = filas.length === 0 || !vistaTablaEmpresa;

  const maxTotal = Math.max(1, ...filas.map(f => f.total));

  empresaChart.innerHTML = filas.map(f => {
    const anchoBarra = (f.total / maxTotal) * 100;
    const pctEntregado = f.total ? (f.entregado / f.total) * 100 : 0;
    const pctPendiente = f.total ? (f.pendiente / f.total) * 100 : 0;
    return `
      <div class="empresa-bar-row" title="${f.cliente}: ${money(f.entregado)} entregado, ${money(f.pendiente)} pendiente">
        <div class="empresa-bar-label">${f.cliente}</div>
        <div class="empresa-bar-track">
          <div class="empresa-bar-fill" style="width:${anchoBarra}%">
            ${f.entregado ? `<div class="seg seg-entregada" style="width:${pctEntregado}%"></div>` : ""}
            ${f.pendiente ? `<div class="seg seg-pendiente" style="width:${pctPendiente}%"></div>` : ""}
          </div>
        </div>
        <div class="empresa-bar-total">${money(f.total)}</div>
      </div>
    `;
  }).join("");

  empresaTablaBody.innerHTML = filas.map(f => `
    <tr>
      <td>${f.cliente}</td>
      <td>${money(f.entregado)}</td>
      <td>${money(f.pendiente)}</td>
      <td>${money(f.pagado)}</td>
      <td>${money(f.porCobrar)}</td>
      <td>${money(f.total)}</td>
    </tr>
  `).join("");
}

// ===================== Estado de cuenta por cliente (Empresa) =====================
const modalEstadoCuenta = document.getElementById("modalEstadoCuenta");
const ecCliente = document.getElementById("ecCliente");
const ecSinCliente = document.getElementById("ecSinCliente");
const ecContenido = document.getElementById("ecContenido");
const ecListaNotas = document.getElementById("ecListaNotas");
const ecBuscar = document.getElementById("ecBuscar");
const ecFiltroMes = document.getElementById("ecFiltroMes");
const ecFiltroPago = document.getElementById("ecFiltroPago");
const ecTablaDesgloseBody = document.getElementById("ecTablaDesgloseBody");
const ecResumen = document.getElementById("ecResumen");

document.getElementById("btnEstadoCuenta").addEventListener("click", () => {
  const listaClientes = [...new Set(notas.map(n => n.cliente).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  ecCliente.innerHTML = `<option value="">Selecciona un cliente...</option>` +
    listaClientes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  ecCliente.value = "";
  ecBuscar.value = "";
  ecFiltroMes.innerHTML = `<option value="todos">Todos los meses</option>`;
  ecFiltroPago.value = "todos";
  ecContenido.hidden = true;
  ecSinCliente.hidden = false;
  ecListaNotas.innerHTML = "";
  modalEstadoCuenta.hidden = false;
});
document.getElementById("btnCerrarEstadoCuenta").addEventListener("click", () => { modalEstadoCuenta.hidden = true; });

ecCliente.addEventListener("change", () => {
  const cliente = ecCliente.value;
  ecBuscar.value = "";
  if (!cliente) {
    ecContenido.hidden = true;
    ecSinCliente.hidden = false;
    ecListaNotas.innerHTML = "";
    ecFiltroMes.innerHTML = `<option value="todos">Todos los meses</option>`;
    ecFiltroPago.value = "todos";
    return;
  }
  ecSinCliente.hidden = true;
  ecContenido.hidden = false;
  ecFiltroPago.value = "todos";

  // Las canceladas no traen nada que cobrar ni desglosar — se dejan fuera, igual que ya se
  // hace con las pagadas en Conciliar pagos.
  // Empiezan SIN marcar (antes se marcaban todas de entrada): así buscar un folio y marcarlo,
  // luego buscar otro y marcarlo también, va ACUMULANDO la selección en vez de arrastrar de
  // regalo todas las demás notas del cliente que nunca se tocaron. Para ver el estado de cuenta
  // completo sigue estando el enlace "Todas".
  const notasCliente = notas.filter(n => n.cliente === cliente && !n.cancelada).sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""));
  // Solo los meses donde este cliente sí tiene notas (no los de todo el negocio) — ver el
  // segundo parámetro, opcional, de llenarFiltroMes.
  llenarFiltroMes(ecFiltroMes, notasCliente);
  ecFiltroMes.value = "todos";
  ecListaNotas.innerHTML = notasCliente.map(n => {
    const { total } = totalesDeNota(n);
    const buscable = buscableDeNota(n);
    // data-folio-interno/data-folio-compra/data-oi/data-folio-factura aparte de data-buscar:
    // para el "marcar por lista" de abajo, que necesita comparar el folio EXACTO (no una
    // búsqueda parcial) contra lo que se pegue — puede traer el folio de la nota (ej. "NV-0052"),
    // el de compra, la orden de ingreso, el de factura, o cualquier mezcla de los cuatro.
    return `
      <label class="check-inline ec-nota-item" data-buscar="${escapeHtml(buscable)}" data-mes="${(n.fecha || "").slice(0, 7)}" data-pagado="${n.pagado ? "1" : "0"}" data-estatus="${n.estatus}" data-folio-interno="${escapeHtml((n.folioInterno || "").trim().toLowerCase())}" data-folio-compra="${escapeHtml((n.folioCompra || "").trim().toLowerCase())}" data-oi="${escapeHtml((n.oi || "").trim().toLowerCase())}" data-folio-factura="${escapeHtml(foliosFacturaNormalizados(n).join("|"))}">
        <input type="checkbox" class="ec-nota-check" value="${n.id}">
        ${escapeHtml(n.folioInterno)} — ${fechaLegible(n.fecha)} — ${money(total)} — ${n.estatus === "entregada" ? "Entregada" : "Pendiente"} — ${n.pagado ? "Pagada" : "Sin pagar"}
      </label>
    `;
  }).join("");

  document.getElementById("ecListaFoliosCompra").value = "";
  renderTablaDesgloseEstadoCuenta();
});

// Para cuando ya se tiene, de otro lado (ej. un desglose de un correo de Auto Plus), la lista de
// folios de compra a facturar — en vez de buscar y marcar cada uno a mano, se pega la lista
// completa y se marcan solas las que coincidan exacto (sin tocar las que ya estuvieran marcadas:
// se suma a la selección, igual que buscar y marcar una por una).
document.getElementById("btnEcMarcarPorLista").addEventListener("click", () => {
  const textoLista = document.getElementById("ecListaFoliosCompra").value;
  const folios = [...new Set(textoLista.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean))];
  if (folios.length === 0) { alert("Pega al menos un folio."); return; }

  const items = [...ecListaNotas.querySelectorAll(".ec-nota-item")];
  const encontrados = [];
  const noEncontrados = [];
  folios.forEach(folio => {
    const folioNorm = folio.toLowerCase();
    const coincidencias = items.filter(label => etiquetaCoincideFolio(label, folioNorm));
    if (coincidencias.length === 0) {
      noEncontrados.push(folio);
      return;
    }
    coincidencias.forEach(label => { label.querySelector(".ec-nota-check").checked = true; });
    encontrados.push(folio);
  });
  renderTablaDesgloseEstadoCuenta();

  let mensaje = `${encontrados.length} de ${folios.length} folio(s) encontrados y marcados.`;
  if (noEncontrados.length) {
    mensaje += `\n\nNo se encontraron en este cliente (revisa que sea el correcto, o que el folio esté bien escrito):\n${noEncontrados.join(", ")}`;
  }
  alert(mensaje);
});

// Igual que el buscador de Conciliar pagos: solo esconde renglones (sin quitarlos del DOM) —
// así una nota que ya estaba marcada no se desmarca sola nada más por dejar de coincidir con
// la búsqueda o el filtro de mes (ver filasEstadoCuenta: cuenta las marcadas aunque estén
// ocultas ahorita, para poder ir acumulando la selección entre varios meses/búsquedas).
function filtrarListaEstadoCuenta() {
  const q = (ecBuscar.value || "").toLowerCase();
  const mes = ecFiltroMes.value;
  const pago = ecFiltroPago.value;
  ecListaNotas.querySelectorAll(".ec-nota-item").forEach(label => {
    const coincideTexto = !q || (label.dataset.buscar || "").includes(q);
    const coincideMes = mes === "todos" || label.dataset.mes === mes;
    const coincidePago = pago === "todos" ? true
      : pago === "sin-pagar" ? label.dataset.pagado === "0"
      : pago === "sin-pagar-entregada" ? (label.dataset.pagado === "0" && label.dataset.estatus === "entregada")
      : label.dataset.pagado === "1";
    label.hidden = !(coincideTexto && coincideMes && coincidePago);
  });
}
ecBuscar.addEventListener("input", filtrarListaEstadoCuenta);
ecFiltroMes.addEventListener("change", filtrarListaEstadoCuenta);
ecFiltroPago.addEventListener("change", filtrarListaEstadoCuenta);

ecListaNotas.addEventListener("change", (e) => {
  if (e.target.matches(".ec-nota-check")) renderTablaDesgloseEstadoCuenta();
});
// "Todas"/"Ninguna" actúan sobre lo que se está viendo AHORITA (respetan la búsqueda + el filtro
// de mes + el de pago) — antes marcaban/desmarcaban literalmente todas las notas del cliente sin
// importar el filtro, así que elegir "Solo sin pagar" y luego "Todas" terminaba marcando también
// las pagadas (que seguían en el DOM nada más ocultas). Las que ya estaban marcadas de un filtro
// anterior no se tocan si ahora quedan fuera de vista, para poder seguir acumulando la selección
// entre varias búsquedas/filtros (ver filtrarListaEstadoCuenta).
document.getElementById("ecSeleccionarTodas").addEventListener("click", (e) => {
  e.preventDefault();
  ecListaNotas.querySelectorAll(".ec-nota-item").forEach(label => {
    if (!label.hidden) label.querySelector(".ec-nota-check").checked = true;
  });
  renderTablaDesgloseEstadoCuenta();
});
document.getElementById("ecSeleccionarNinguna").addEventListener("click", (e) => {
  e.preventDefault();
  ecListaNotas.querySelectorAll(".ec-nota-item").forEach(label => {
    if (!label.hidden) label.querySelector(".ec-nota-check").checked = false;
  });
  renderTablaDesgloseEstadoCuenta();
});

// Desglosa, en una fila por pieza, las notas del cliente elegido que estén marcadas en la lista —
// con todos los datos que se le han ido agregando a la nota (orden de compra, vehículo, dónde se
// entregó, quién la solicitó, etc.), para verlas o exportarlas igual en pantalla y en Excel.
function filasEstadoCuenta() {
  const cliente = ecCliente.value;
  // Cuentan TODAS las marcadas, aunque el buscador las tenga ocultas ahorita — a propósito:
  // la idea es poder buscar un folio, marcarlo, buscar otro y marcarlo también, y que la
  // selección se vaya acumulando en vez de perderse cada vez que el texto de búsqueda cambia.
  // (Antes se excluían las ocultas para evitar que notas marcadas por default sin querer
  // colaran en el total; ese problema ya no existe porque ahora la lista empieza sin ninguna
  // marcada — ver el render de ecListaNotas más arriba.)
  const idsMarcados = new Set(
    [...ecListaNotas.querySelectorAll(".ec-nota-check:checked")].map(c => c.value)
  );
  const notasCliente = notas
    .filter(n => n.cliente === cliente && idsMarcados.has(String(n.id)))
    .sort((a, b) => (a.fecha || "").localeCompare(b.fecha || ""));

  const filas = [];
  notasCliente.forEach(nota => {
    // Las piezas ya devueltas (total o parcialmente) no se facturan ni cuentan en el desglose —
    // igual que el total de la nota ya las descuenta (ver totalesDeNota).
    const yaDevueltas = cantidadesYaDevueltas(nota);
    nota.items.forEach((it, i) => {
      const cantidad = Math.max(0, (Number(it.cantidad) || 0) - (yaDevueltas[i] || 0));
      if (cantidad === 0) return;
      const precioUnitario = Number(it.precioSinIva) || 0;
      const importe = cantidad * precioUnitario;
      const ivaPct = Number(nota.ivaPct ?? 16);
      filas.push({
        folio: nota.folioInterno || "",
        fecha: fechaLegible(nota.fecha),
        estatus: nota.estatus === "entregada" ? "Entregada" : "Pendiente",
        pago: nota.pagado ? "Pagado" : "Pendiente",
        folioFactura: folioFacturaDeNota(nota),
        rfc: nota.rfc || "",
        domicilio: nota.domicilio || "",
        oi: nota.oi || "",
        folioCompra: nota.folioCompra || "",
        entrega: nota.entrega || "",
        placas: nota.placas || "",
        vehiculo: nota.vehiculo || "",
        solicito: nota.solicito || "",
        descripcion: it.descripcion || "",
        cantidad,
        precioUnitario,
        importe,
        conIva: importe * (1 + ivaPct / 100),
      });
    });
  });
  return filas;
}

function renderTablaDesgloseEstadoCuenta() {
  const filas = filasEstadoCuenta();
  ecTablaDesgloseBody.innerHTML = filas.map(f => `
    <tr>
      <td>${escapeHtml(f.folio)}</td>
      <td>${escapeHtml(f.fecha)}</td>
      <td>${escapeHtml(f.estatus)}</td>
      <td>${escapeHtml(f.rfc)}</td>
      <td>${escapeHtml(f.domicilio)}</td>
      <td>${escapeHtml(f.oi)}</td>
      <td>${escapeHtml(f.folioCompra)}</td>
      <td>${escapeHtml(f.entrega)}</td>
      <td>${escapeHtml(f.placas)}</td>
      <td>${escapeHtml(f.vehiculo)}</td>
      <td>${escapeHtml(f.solicito)}</td>
      <td>${escapeHtml(f.descripcion)}</td>
      <td>${f.cantidad}</td>
      <td>${money(f.precioUnitario)}</td>
      <td>${money(f.importe)}</td>
      <td>${money(f.conIva)}</td>
    </tr>
  `).join("");

  if (filas.length === 0) {
    ecResumen.textContent = "No hay piezas para mostrar (marca al menos una nota).";
    return;
  }
  // Con IVA: lo que de verdad se le cobra al cliente — el resumen no debe mostrar el subtotal.
  const totalConIva = filas.reduce((s, f) => s + f.conIva, 0);
  const numNotas = new Set(filas.map(f => f.folio)).size;
  ecResumen.textContent = `${filas.length} pieza(s) en ${numNotas} nota(s) — Total: ${money(totalConIva)}`;
}

document.getElementById("btnEcExportar").addEventListener("click", () => {
  const cliente = ecCliente.value;
  if (!cliente) { alert("Elige un cliente primero."); return; }
  const filas = filasEstadoCuenta();
  if (filas.length === 0) { alert("No hay piezas seleccionadas para exportar."); return; }
  if (!window.XLSX) { alert("No se pudo cargar el componente de Excel. Revisa tu conexión e intenta de nuevo."); return; }

  const encabezados = [
    "Folio", "Fecha", "Estatus", "RFC", "Domicilio", "Orden de ingreso", "Folio de compra",
    "Entrega", "Placas", "Vehículo", "Solicitó", "Descripción", "Cantidad", "Precio unitario", "Importe",
    "Con iva", "Pago", "Folio de factura",
  ];
  // Índices (0-based) de las columnas de dinero, para darles formato de moneda abajo — tienen que
  // verse como dinero en Excel, no como un número a secas.
  const COL_PRECIO_UNITARIO = 13, COL_IMPORTE = 14, COL_CON_IVA = 15;
  const filasHoja = filas.map(f => [
    f.folio, f.fecha, f.estatus, f.rfc, f.domicilio, f.oi, f.folioCompra, f.entrega,
    f.placas, f.vehiculo, f.solicito, f.descripcion, f.cantidad, f.precioUnitario, f.importe, f.conIva,
    f.pago, f.folioFactura,
  ]);
  const totalGeneral = filas.reduce((s, f) => s + f.importe, 0);
  const totalConIva = filas.reduce((s, f) => s + f.conIva, 0);
  filasHoja.push([]);
  filasHoja.push(["", "", "", "", "", "", "", "", "", "", "", "", "", "TOTAL", totalGeneral, totalConIva, "", ""]);

  const hoja = XLSX.utils.aoa_to_sheet([[`Estado de cuenta — ${cliente}`], [], encabezados, ...filasHoja]);
  hoja["!cols"] = encabezados.map(() => ({ wch: 16 }));
  hoja["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: encabezados.length - 1 } }];

  // Formato contable de moneda ($#,##0.00), en vez del número a secas que ponía aoa_to_sheet.
  const FORMATO_MONEDA = `_-"$"* #,##0.00_-;\\-"$"* #,##0.00_-;_-"$"* "-"??_-;_-@_-`;
  [...Array(filasHoja.length).keys()].forEach(i => {
    const fila = 3 + i; // 0-based: título(0), vacío(1), encabezados(2), datos desde la 3
    [COL_PRECIO_UNITARIO, COL_IMPORTE, COL_CON_IVA].forEach(col => {
      const celda = hoja[XLSX.utils.encode_cell({ r: fila, c: col })];
      if (celda) celda.z = FORMATO_MONEDA;
    });
  });

  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, "Estado de cuenta");
  const nombreArchivo = `estado-de-cuenta-${cliente.replace(/[^A-Za-z0-9]+/g, "-")}-${hoyISO()}.xlsx`;
  XLSX.writeFile(libro, nombreArchivo);
});

// Mismo archivo de facturación del botón 🧾 de cada nota (formato Contalink: Plantilla/Productos/
// Impuestos), pero de manera masiva: toma las notas marcadas en esta misma lista de Estado de
// cuenta (un cliente, varias notas a la vez) y junta todas sus piezas en una sola Plantilla, cada
// una con el vehículo, la orden de ingreso y el folio de compra de SU nota pegados a la
// descripción.
document.getElementById("btnEcExportarFacturacion").addEventListener("click", () => {
  const cliente = ecCliente.value;
  if (!cliente) { alert("Elige un cliente primero."); return; }
  const filasDesglose = filasEstadoCuenta();
  if (filasDesglose.length === 0) { alert("No hay piezas seleccionadas para exportar."); return; }
  if (!window.XLSX) { alert("No se pudo cargar el componente de Excel. Revisa tu conexión e intenta de nuevo."); return; }

  const filas = filasDesglose.map(f => ({
    cantidad: f.cantidad,
    concepto: conceptoDePieza(f.descripcion),
    descripcion: descripcionFacturacion(f.descripcion, f),
    precio: f.precioUnitario,
  }));
  const nombreArchivo = `facturacion-${cliente.replace(/[^A-Za-z0-9]+/g, "-")}-${hoyISO()}.xlsx`;
  XLSX.writeFile(construirLibroFacturacion(filas), nombreArchivo);
});

// Para cuando una sola factura cubre muchas notas a la vez (ej. 43 notas en una factura): en vez
// de ir a "Documentos adicionales" de cada nota una por una, se marcan aquí (en esta misma lista
// de Estado de cuenta) y se les asigna el folio a todas de un jalón. Como no hay un PDF de esa
// factura adjunto a cada nota en particular, se guarda como un "documento" sin archivo (sin
// url) — nada más para que el folio quede registrado y se vea en la columna "Folio factura" de
// la lista (ver renderListaDocumentosExtra, ajustado para no mostrar un link roto en ese caso).
document.getElementById("btnEcAsignarFolioFactura").addEventListener("click", async () => {
  const cliente = ecCliente.value;
  if (!cliente) { alert("Elige un cliente primero."); return; }
  const idsMarcados = [...ecListaNotas.querySelectorAll(".ec-nota-check:checked")].map(c => c.value);
  if (idsMarcados.length === 0) { alert("Marca al menos una nota."); return; }

  const notasElegidas = notas.filter(n => idsMarcados.includes(String(n.id)));
  const folio = prompt(`Folio de factura a asignar a ${notasElegidas.length} nota(s):`);
  if (folio === null) return;
  const folioLimpio = folio.trim();
  if (!folioLimpio) { alert("Escribe un folio de factura."); return; }

  const btn = document.getElementById("btnEcAsignarFolioFactura");
  const textoOriginal = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Asignando…";
  const resultados = await Promise.all(notasElegidas.map(async (nota) => {
    const nuevosDocs = [...(nota.documentosExtra || []), {
      nombre: `Factura ${folioLimpio}`,
      folioFactura: folioLimpio,
      subidoEn: new Date().toISOString(),
      url: null,
    }];
    const { error } = await sb.from("notas_venta").update({ documentos_extra: nuevosDocs }).eq("id", nota.id);
    return !error;
  }));
  btn.disabled = false;
  btn.textContent = textoOriginal;

  await cargarNotas();
  const exitosas = resultados.filter(Boolean).length;
  if (exitosas < notasElegidas.length) {
    mostrarError(`Folio ${folioLimpio} asignado a ${exitosas} de ${notasElegidas.length} nota(s); hubo un error en las demás.`);
  } else {
    alert(`Folio ${folioLimpio} asignado a ${exitosas} nota(s).`);
  }
});

// ===================== Conciliar pagos (Empresa) =====================
// A propósito solo vive aquí, en Empresa — no hay ícono de "marcar como pagada" en Notas de
// Venta, para que sea el dueño (quien entra a Empresa) el único que concilia pagos.
const modalConciliarPagos = document.getElementById("modalConciliarPagos");
const cpCliente = document.getElementById("cpCliente");
const cpBuscar = document.getElementById("cpBuscar");
const cpListaNotas = document.getElementById("cpListaNotas");
const cpVacio = document.getElementById("cpVacio");
const cpTotal = document.getElementById("cpTotal");

document.getElementById("btnConciliarPagos").addEventListener("click", () => {
  const listaClientes = [...new Set(notas.filter(n => !n.pagado && !n.cancelada).map(n => n.cliente).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  cpCliente.innerHTML = `<option value="">Todos los clientes</option>` +
    listaClientes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  cpCliente.value = "";
  renderListaConciliarPagos();
  modalConciliarPagos.hidden = false;
});
document.getElementById("btnCerrarConciliarPagos").addEventListener("click", () => { modalConciliarPagos.hidden = true; });

// El cliente es opcional: sin elegir ninguno (value "") se listan las notas sin pagar de TODOS,
// para poder buscar directo un folio/RFC/placas/etc. sin tener que saber de antemano de qué
// cliente es. Al elegir uno sí se marcan todas de entrada (como antes: ayuda a pagar de un jalón
// todo lo pendiente de ese cliente); viendo varios clientes de golpe empiezan SIN marcar, para no
// arriesgarse a conciliar sin querer una nota de otro cliente mientras se busca una en particular.
function renderListaConciliarPagos() {
  const cliente = cpCliente.value;
  cpBuscar.value = "";

  const notasFiltradas = notas
    .filter(n => (!cliente || n.cliente === cliente) && !n.pagado && !n.cancelada)
    .sort((a, b) => (a.fecha || "").localeCompare(b.fecha || ""));

  cpVacio.hidden = notasFiltradas.length !== 0;
  cpListaNotas.innerHTML = notasFiltradas.map(n => {
    const { total } = totalesDeNota(n);
    const buscable = buscableDeNota(n);
    const etiquetaCliente = cliente ? "" : ` — ${escapeHtml(n.cliente || "(Sin cliente)")}`;
    // data-folio-interno/data-folio-compra/data-oi/data-folio-factura: para "marcar por lista"
    // de abajo, igual que en Estado de cuenta.
    return `
      <label class="check-inline ec-nota-item" data-buscar="${escapeHtml(buscable)}" data-folio-interno="${escapeHtml((n.folioInterno || "").trim().toLowerCase())}" data-folio-compra="${escapeHtml((n.folioCompra || "").trim().toLowerCase())}" data-oi="${escapeHtml((n.oi || "").trim().toLowerCase())}" data-folio-factura="${escapeHtml(foliosFacturaNormalizados(n).join("|"))}">
        <input type="checkbox" class="cp-nota-check" value="${n.id}"${cliente ? " checked" : ""}>
        ${escapeHtml(n.folioInterno)}${etiquetaCliente} — ${fechaLegible(n.fecha)} — ${money(total)} — ${n.estatus === "entregada" ? "Entregada" : "Pendiente"}
      </label>
    `;
  }).join("");
  document.getElementById("cpListaFoliosCompra").value = "";
  actualizarTotalConciliarPagos();
}
cpCliente.addEventListener("change", renderListaConciliarPagos);

// Igual que en Estado de cuenta: pegar una lista de folios de compra y marcar solas las notas
// que coincidan exacto, sumándose a lo ya marcado. Aquí funciona también con "Todos los
// clientes" elegido — busca entre todas las notas sin pagar que se estén mostrando, no solo las
// de un cliente.
document.getElementById("btnCpMarcarPorLista").addEventListener("click", () => {
  const textoLista = document.getElementById("cpListaFoliosCompra").value;
  const folios = [...new Set(textoLista.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean))];
  if (folios.length === 0) { alert("Pega al menos un folio."); return; }

  const items = [...cpListaNotas.querySelectorAll(".ec-nota-item")];
  const encontrados = [];
  const yaPagados = [];
  const noEncontrados = [];
  folios.forEach(folio => {
    const folioNorm = folio.toLowerCase();
    const coincidencias = items.filter(label => etiquetaCoincideFolio(label, folioNorm));
    if (coincidencias.length === 0) {
      // Conciliar pagos solo lista notas SIN pagar — si el folio no aparece ahí pero sí
      // pertenece a una nota ya pagada, hay que decirlo así en vez de "no se encontró", que
      // suena a folio mal escrito o cliente equivocado cuando en realidad ya está resuelto.
      const notaPagada = notas.find(n => n.pagado && !n.cancelada && notaCoincideFolio(n, folioNorm));
      if (notaPagada) yaPagados.push(`${folio} (${notaPagada.folioInterno})`);
      else noEncontrados.push(folio);
      return;
    }
    coincidencias.forEach(label => { label.querySelector(".cp-nota-check").checked = true; });
    encontrados.push(folio);
  });
  actualizarTotalConciliarPagos();

  let mensaje = `${encontrados.length} de ${folios.length} folio(s) encontrados y marcados.`;
  if (yaPagados.length) {
    mensaje += `\n\nYa estaban marcados como pagados (por eso no aparecen en esta lista):\n${yaPagados.join(", ")}`;
  }
  if (noEncontrados.length) {
    mensaje += `\n\nNo se encontraron entre las notas sin pagar que se están mostrando (revisa el cliente elegido, o que el folio esté bien escrito):\n${noEncontrados.join(", ")}`;
  }
  alert(mensaje);
});

// Igual que el buscador de Notas de Venta, pero solo esconde renglones (sin quitarlos del DOM) —
// así una nota que ya se había marcado no se desmarca sola nada más por dejar de coincidir con la
// búsqueda.
function filtrarListaConciliarPagos() {
  const q = (cpBuscar.value || "").toLowerCase();
  cpListaNotas.querySelectorAll(".ec-nota-item").forEach(label => {
    label.hidden = !(!q || (label.dataset.buscar || "").includes(q));
  });
}
cpBuscar.addEventListener("input", filtrarListaConciliarPagos);

// Suma el total (con IVA, igual que la columna Total del resto de la app) de las notas que sigan
// marcadas en la lista, para mostrarlo ANTES de confirmar — así no hay sorpresas si al final se
// desmarca alguna. Ya no se limita al cliente elegido: con "Todos los clientes" puede haber
// marcadas de varios a la vez, y los ids ya identifican la nota sin ambigüedad.
function actualizarTotalConciliarPagos() {
  // Igual que en Estado de cuenta: una nota marcada pero oculta por el buscador no debe contar
  // ni en el total ni, más importante, al confirmar — ver btnCpConfirmar más abajo.
  const idsMarcados = new Set(
    [...cpListaNotas.querySelectorAll(".cp-nota-check:checked")]
      .filter(c => !c.closest(".ec-nota-item").hidden)
      .map(c => c.value)
  );
  const seleccionadas = notas.filter(n => !n.pagado && !n.cancelada && idsMarcados.has(String(n.id)));
  const total = seleccionadas.reduce((s, n) => s + totalesDeNota(n).total, 0);
  cpTotal.textContent = seleccionadas.length
    ? `${seleccionadas.length} nota(s) seleccionada(s) — Total a conciliar: ${money(total)}`
    : "Ninguna nota seleccionada.";
}

cpListaNotas.addEventListener("change", (e) => {
  if (e.target.matches(".cp-nota-check")) actualizarTotalConciliarPagos();
});
// "Todas"/"Ninguna" solo tocan lo que se ve en pantalla — si hay una búsqueda activa, no afectan
// las notas ya filtradas fuera de vista.
document.getElementById("cpSeleccionarTodas").addEventListener("click", (e) => {
  e.preventDefault();
  cpListaNotas.querySelectorAll(".ec-nota-item").forEach(label => {
    if (!label.hidden) label.querySelector(".cp-nota-check").checked = true;
  });
  actualizarTotalConciliarPagos();
});
document.getElementById("cpSeleccionarNinguna").addEventListener("click", (e) => {
  e.preventDefault();
  cpListaNotas.querySelectorAll(".ec-nota-item").forEach(label => {
    if (!label.hidden) label.querySelector(".cp-nota-check").checked = false;
  });
  actualizarTotalConciliarPagos();
});

document.getElementById("btnCpConfirmar").addEventListener("click", async () => {
  // Igual que arriba: una nota marcada pero oculta por el buscador no debe marcarse como pagada
  // sin que se vea — si no, buscar un folio para confirmarlo podía terminar pagando también
  // notas de una búsqueda anterior que ya no se estaban viendo.
  const idsMarcados = [...cpListaNotas.querySelectorAll(".cp-nota-check:checked")]
    .filter(c => !c.closest(".ec-nota-item").hidden)
    .map(c => c.value);
  if (idsMarcados.length === 0) { alert("Selecciona al menos una nota."); return; }

  const seleccionadas = notas.filter(n => !n.pagado && idsMarcados.includes(String(n.id)));
  const total = seleccionadas.reduce((s, n) => s + totalesDeNota(n).total, 0);
  // Con "Todos los clientes" la selección puede mezclar notas de varios — se deja claro de quién
  // es cada folio en ese caso, para no confirmar a ciegas.
  const variosClientes = new Set(seleccionadas.map(n => n.cliente)).size > 1;
  const folios = seleccionadas.map(n => variosClientes ? `${n.folioInterno} (${n.cliente})` : n.folioInterno).join(", ");
  if (!confirm(`¿Marcar ${seleccionadas.length} nota(s) (${folios}) como pagadas, por un total de ${money(total)}?`)) return;

  const { error } = await sb.from("notas_venta").update({ pagado: true }).in("id", idsMarcados);
  if (error) { mostrarError("No se pudo conciliar el pago: " + error.message); return; }
  await cargarNotas();
  modalConciliarPagos.hidden = true;
  alert(`${seleccionadas.length} nota(s) marcadas como pagadas.`);
});

const clientesBody = document.getElementById("clientesBody");
const clientesVacio = document.getElementById("clientesVacio");
const buscarCliente = document.getElementById("buscarCliente");

function renderClientes() {
  const q = (buscarCliente.value || "").toLowerCase();
  const filtrados = clientes.filter(c => {
    if (!q) return true;
    return [c.clave, c.razonSocial, c.rfc].join(" ").toLowerCase().includes(q);
  });

  clientesBody.innerHTML = "";
  clientesVacio.hidden = clientes.length !== 0;

  filtrados.forEach(c => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${c.clave || ""}</td>
      <td>${c.razonSocial}</td>
      <td>${c.rfc || ""}</td>
      <td>${c.telefono || ""}</td>
      <td><span class="badge ${c.activo ? "entregada" : "pendiente"}">${c.activo ? "Activo" : "Inactivo"}</span></td>
      <td>
        <button class="btn-icono" title="Editar" data-accion="editar-cliente" data-id="${c.id}">✏️</button>
        <button class="btn-icono" title="Eliminar" data-accion="eliminar-cliente" data-id="${c.id}">🗑️</button>
      </td>
    `;
    clientesBody.appendChild(tr);
  });
}
buscarCliente.addEventListener("input", renderClientes);

clientesBody.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-accion]");
  if (!btn) return;
  const id = btn.dataset.id;
  const cliente = clientes.find(c => c.id === id);
  if (!cliente) return;
  if (btn.dataset.accion === "editar-cliente") abrirModalCliente(cliente);
  if (btn.dataset.accion === "eliminar-cliente") {
    if (confirm(`¿Eliminar al cliente "${cliente.razonSocial}"? Esta acción no se puede deshacer.`)) {
      const { error } = await sb.from("clientes").delete().eq("id", id);
      if (error) { mostrarError("No se pudo eliminar: " + error.message); return; }
      await cargarClientes();
    }
  }
});

const modalCliente = document.getElementById("modalCliente");
const formCliente = document.getElementById("formCliente");
const clienteModalTitulo = document.getElementById("clienteModalTitulo");

function limpiarFormularioCliente() {
  clienteModalTitulo.textContent = "Nuevo cliente";
  document.getElementById("clienteId").value = "";
  document.getElementById("cliClave").value = "";
  document.getElementById("cliRazonSocial").value = "";
  document.getElementById("cliRfc").value = "";
  document.getElementById("cliRegimenFiscal").value = "";
  document.getElementById("cliMetodoPago").value = "PUE";
  document.getElementById("cliUsoCfdi").value = "";
  document.getElementById("cliFormaPago").value = "";
  document.getElementById("cliCorreo").value = "";
  document.getElementById("cliCp").value = "";
  document.getElementById("cliPais").value = "México";
  document.getElementById("cliCalle").value = "";
  document.getElementById("cliNumExt").value = "";
  document.getElementById("cliNumInt").value = "";
  document.getElementById("cliColonia").value = "";
  document.getElementById("cliMunicipio").value = "";
  document.getElementById("cliEstado").value = "";
  document.getElementById("cliTelefono").value = "";
  document.getElementById("cliGoogleSheetId").value = "";
  document.getElementById("cliActivo").checked = true;
  document.getElementById("cliAltaPos").checked = false;
}

function abrirModalCliente(cliente) {
  const seccionSucursales = document.getElementById("seccionSucursales");
  const avisoGuardaPrimero = document.getElementById("avisoGuardaPrimeroSucursales");
  if (cliente) {
    clienteModalTitulo.textContent = "Editar cliente";
    seccionSucursales.hidden = false;
    avisoGuardaPrimero.hidden = true;
    renderSucursalesDeCliente(cliente.id);
    document.getElementById("clienteId").value = cliente.id;
    document.getElementById("cliClave").value = cliente.clave || "";
    document.getElementById("cliRazonSocial").value = cliente.razonSocial || "";
    document.getElementById("cliRfc").value = cliente.rfc || "";
    document.getElementById("cliRegimenFiscal").value = cliente.regimenFiscal || "";
    document.getElementById("cliMetodoPago").value = cliente.metodoPago || "PUE";
    document.getElementById("cliUsoCfdi").value = cliente.usoCfdi || "";
    document.getElementById("cliFormaPago").value = cliente.formaPago || "";
    document.getElementById("cliCorreo").value = cliente.correo || "";
    document.getElementById("cliCp").value = cliente.codigoPostal || "";
    document.getElementById("cliPais").value = cliente.paisResidencia || "México";
    document.getElementById("cliCalle").value = cliente.calle || "";
    document.getElementById("cliNumExt").value = cliente.numeroExterior || "";
    document.getElementById("cliNumInt").value = cliente.numeroInterior || "";
    document.getElementById("cliColonia").value = cliente.colonia || "";
    document.getElementById("cliMunicipio").value = cliente.municipio || "";
    document.getElementById("cliEstado").value = cliente.estado || "";
    document.getElementById("cliTelefono").value = cliente.telefono || "";
    document.getElementById("cliGoogleSheetId").value = cliente.googleSheetId || "";
    document.getElementById("cliActivo").checked = !!cliente.activo;
    document.getElementById("cliAltaPos").checked = !!cliente.altaPos;
  } else {
    limpiarFormularioCliente();
    seccionSucursales.hidden = true;
    avisoGuardaPrimero.hidden = false;
  }
  modalCliente.hidden = false;
}

document.getElementById("btnNuevoCliente").addEventListener("click", () => abrirModalCliente(null));
document.getElementById("btnCancelarCliente").addEventListener("click", () => { modalCliente.hidden = true; });

formCliente.addEventListener("submit", async (e) => {
  e.preventDefault();
  const idExistente = document.getElementById("clienteId").value;
  const esNuevo = !idExistente;

  const cliente = {
    clave: document.getElementById("cliClave").value.trim(),
    razonSocial: document.getElementById("cliRazonSocial").value.trim(),
    rfc: document.getElementById("cliRfc").value.trim().toUpperCase(),
    regimenFiscal: document.getElementById("cliRegimenFiscal").value,
    metodoPago: document.getElementById("cliMetodoPago").value,
    usoCfdi: document.getElementById("cliUsoCfdi").value,
    formaPago: document.getElementById("cliFormaPago").value,
    correo: document.getElementById("cliCorreo").value.trim(),
    codigoPostal: document.getElementById("cliCp").value.trim(),
    paisResidencia: document.getElementById("cliPais").value.trim() || "México",
    calle: document.getElementById("cliCalle").value.trim(),
    numeroExterior: document.getElementById("cliNumExt").value.trim(),
    numeroInterior: document.getElementById("cliNumInt").value.trim(),
    colonia: document.getElementById("cliColonia").value.trim(),
    municipio: document.getElementById("cliMunicipio").value.trim(),
    estado: document.getElementById("cliEstado").value,
    telefono: document.getElementById("cliTelefono").value.trim(),
    // Acepta tanto el ID solo como la URL completa de la hoja (lo más fácil de copiar/pegar) —
    // el ID siempre es el pedazo entre "/d/" y el siguiente "/" en la URL.
    googleSheetId: (() => {
      const valor = document.getElementById("cliGoogleSheetId").value.trim();
      const m = valor.match(/\/d\/([a-zA-Z0-9_-]+)/);
      return m ? m[1] : valor;
    })(),
    activo: document.getElementById("cliActivo").checked,
    altaPos: document.getElementById("cliAltaPos").checked,
  };

  const submitBtn = formCliente.querySelector("button[type=submit]");
  submitBtn.disabled = true;
  try {
    if (esNuevo) {
      const { data, error } = await sb.from("clientes").insert(clienteToRow(cliente)).select().single();
      if (error) throw error;
      await cargarClientes();
      // Se deja el modal abierto, ya en modo edición, para poder agregar sucursales de una vez.
      abrirModalCliente(rowToCliente(data));
    } else {
      const { error } = await sb.from("clientes").update(clienteToRow(cliente)).eq("id", idExistente);
      if (error) throw error;
      await cargarClientes();
      modalCliente.hidden = true;
    }
  } catch (err) {
    mostrarError("No se pudo guardar el cliente: " + err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

// ===================== Sucursales (por cliente) =====================
let sucursales = [];

// Arma un domicilio completo a partir de calle, número, colonia, municipio y C.P.
function formatearDomicilio({ calle, numeroExterior, colonia, municipio, codigoPostal }) {
  const calleNumero = [calle, numeroExterior].filter(Boolean).join(" ");
  const partes = [calleNumero, colonia, municipio].filter(Boolean);
  let texto = partes.join(", ");
  if (codigoPostal) texto += (texto ? ", " : "") + "CP " + codigoPostal;
  return texto;
}

function sucursalToRow(s) {
  return {
    cliente_id: s.clienteId,
    nombre: s.nombre,
    calle: s.calle,
    numero_exterior: s.numeroExterior,
    colonia: s.colonia,
    municipio: s.municipio,
    codigo_postal: s.codigoPostal,
    activa: s.activa,
  };
}
function rowToSucursal(row) {
  return {
    id: row.id,
    clienteId: row.cliente_id,
    nombre: row.nombre,
    calle: row.calle,
    numeroExterior: row.numero_exterior,
    colonia: row.colonia,
    municipio: row.municipio,
    codigoPostal: row.codigo_postal,
    activa: row.activa,
  };
}

async function cargarSucursales() {
  const { data, error } = await sb.from("sucursales").select("*").order("nombre", { ascending: true });
  if (error) {
    mostrarError("No se pudieron cargar las sucursales: " + error.message);
    return;
  }
  sucursales = (data || []).map(rowToSucursal);
}

function renderSucursalesDeCliente(clienteId) {
  const sucursalesBody = document.getElementById("sucursalesBody");
  const sucursalesVacio = document.getElementById("sucursalesVacio");
  const deEsteCliente = sucursales.filter(s => s.clienteId === clienteId);

  sucursalesBody.innerHTML = "";
  sucursalesVacio.hidden = deEsteCliente.length !== 0;

  deEsteCliente.forEach(s => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${s.nombre}</td>
      <td>${formatearDomicilio(s)}</td>
      <td><button type="button" class="btn-icono" data-accion="eliminar-sucursal" data-id="${s.id}">✕</button></td>
    `;
    sucursalesBody.appendChild(tr);
  });
}

document.getElementById("sucursalesBody").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-accion='eliminar-sucursal']");
  if (!btn) return;
  const { error } = await sb.from("sucursales").delete().eq("id", btn.dataset.id);
  if (error) { mostrarError("No se pudo eliminar la sucursal: " + error.message); return; }
  await cargarSucursales();
  renderSucursalesDeCliente(document.getElementById("clienteId").value);
});

document.getElementById("btnAgregarSucursal").addEventListener("click", async () => {
  const clienteId = document.getElementById("clienteId").value;
  if (!clienteId) return;
  const nombreInput = document.getElementById("nuevaSucursalNombre");
  const calleInput = document.getElementById("nuevaSucursalCalle");
  const numeroInput = document.getElementById("nuevaSucursalNumero");
  const coloniaInput = document.getElementById("nuevaSucursalColonia");
  const municipioInput = document.getElementById("nuevaSucursalMunicipio");
  const cpInput = document.getElementById("nuevaSucursalCp");
  const nombre = nombreInput.value.trim().toUpperCase();
  if (!nombre) { nombreInput.focus(); return; }

  const { error } = await sb.from("sucursales").insert({
    cliente_id: clienteId,
    nombre,
    calle: calleInput.value.trim().toUpperCase() || null,
    numero_exterior: numeroInput.value.trim().toUpperCase() || null,
    colonia: coloniaInput.value.trim().toUpperCase() || null,
    municipio: municipioInput.value.trim().toUpperCase() || null,
    codigo_postal: cpInput.value.trim() || null,
    activa: true,
  });
  if (error) { mostrarError("No se pudo agregar la sucursal: " + error.message); return; }

  [nombreInput, calleInput, numeroInput, coloniaInput, municipioInput, cpInput].forEach(i => { i.value = ""; });
  await cargarSucursales();
  renderSucursalesDeCliente(clienteId);
});

// ===================== Ajustes / respaldo =====================
document.getElementById("btnExportar").addEventListener("click", () => {
  const data = JSON.stringify({ notas, config }, null, 2);
  const blob = new Blob([data], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `respaldo-notas-venta-${hoyISO()}.json`;
  a.click();
});

// ===================== Inicio =====================
if (sb) sb.auth.getSession().then(({ data }) => {
  if (!data.session) {
    pantallaLogin.hidden = false;
    topbar.hidden = true;
    mainEl.hidden = true;
  }
});
