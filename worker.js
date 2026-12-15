// Worker de la app: sirve los archivos estáticos de siempre, y además corre cada hora (ver
// wrangler.jsonc → triggers.crons) un respaldo a GitHub y, si está configurado, una actualización
// de las hojas de Google Sheets que se comparten con los clientes (ver README.md, "Compartir con
// tus clientes por Google Sheets").
//
// Necesita estos secretos configurados en Cloudflare (nunca van en este archivo ni en el repo):
//   wrangler secret put SUPABASE_SERVICE_ROLE_KEY     ← Panel de Supabase > Settings > API > service_role
//   wrangler secret put GITHUB_TOKEN                  ← Token de GitHub con permiso de escritura al repo de respaldos
//   wrangler secret put GOOGLE_SERVICE_ACCOUNT_EMAIL   ← "client_email" del JSON de la cuenta de servicio de Google
//   wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY     ← "private_key" del mismo JSON (el bloque completo, con los \n)
// Y dos variables normales (sí pueden ir en wrangler.jsonc, no son secretas):
//   GITHUB_REPO   ← ej. "pedromarq200-dev/refacciones-respaldos"
//   GITHUB_BRANCH ← ej. "main"
//
// Los dos secretos de Google son opcionales: si no están configurados, la actualización a Google
// Sheets simplemente se omite (sin tronar el respaldo a GitHub, que es independiente).

export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    // La cajita y los archivos se suben después de las notas, no al mismo tiempo: dos commits
    // simultáneos a la misma rama del repo de respaldos pueden chocar en GitHub — y de hecho eso
    // es justo lo que le pasaba a respaldarArchivos() cuando corría en paralelo (su propio
    // ctx.waitUntil aparte): el manifiesto (archivos/manifest.json) nunca llegó a guardarse ni una
    // sola vez, aunque los archivos sí se iban subiendo uno por uno, porque ese último commit del
    // manifiesto siempre coincidía con el momento de mayor riesgo de choque con los otros dos
    // respaldos. Si alguno de los tres falla, los demás corren igual.
    ctx.waitUntil((async () => {
      try { await hacerRespaldo(env); } finally {
        try { await respaldarCajita(env); } finally { await respaldarArchivos(env); }
      }
    })());
    ctx.waitUntil(sincronizarGoogleSheets(env));
  },
};

// Tablas que se respaldan completas (los datos). Los archivos (fotos/PDFs de órdenes de compra,
// evidencias de entrega/devolución, documentos adicionales) se respaldan aparte, ver
// respaldarArchivos() más abajo — viven en Supabase Storage, no en estas tablas.
const TABLAS_A_RESPALDAR = ["notas_venta", "clientes", "sucursales", "negocio_config"];

async function hacerRespaldo(env) {
  const faltantes = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GITHUB_TOKEN", "GITHUB_REPO"]
    .filter(k => !env[k]);
  if (faltantes.length) {
    throw new Error(`Respaldo no configurado, faltan estas variables/secretos: ${faltantes.join(", ")}`);
  }

  const respaldo = { generado_en: new Date().toISOString() };
  for (const tabla of TABLAS_A_RESPALDAR) {
    respaldo[tabla] = await leerTablaSupabase(env, tabla);
  }

  await subirArchivoAGitHub(env, JSON.stringify(respaldo, null, 2));
}

// Cajita para mis papás (página /cajita/): sus tablas van a un archivo aparte
// (respaldos/cajita.json), para no mezclarlas con las notas de venta. Corre por separado de
// hacerRespaldo(): si algo falla aquí (ej. todavía no se corre schema_cajita_mensual.sql y falta
// la tabla de gastos automáticos), el respaldo de las notas sigue sin problema.
// cajita_personas incluye el PIN cifrado (no se puede leer el PIN con él), para poder restaurar
// la cajita tal cual sin pedirle a nadie que se vuelva a agregar.
const TABLAS_CAJITA = ["cajita_personas", "cajita_movimientos", "cajita_recurrentes"];

async function respaldarCajita(env) {
  const faltantes = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GITHUB_TOKEN", "GITHUB_REPO"]
    .filter(k => !env[k]);
  if (faltantes.length) return; // el respaldo de datos ya avisa de esto; aquí nada más se omite

  const respaldo = { generado_en: new Date().toISOString() };
  for (const tabla of TABLAS_CAJITA) {
    respaldo[tabla] = await leerTablaSupabase(env, tabla);
  }
  await subirArchivoAGitHub(env, JSON.stringify(respaldo, null, 2), "respaldos/cajita.json", "Respaldo automático de la cajita");
}

async function leerTablaSupabase(env, tabla) {
  const resp = await fetch(`${env.SUPABASE_URL}/rest/v1/${tabla}?select=*`, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });
  if (!resp.ok) {
    throw new Error(`No se pudo leer la tabla "${tabla}" de Supabase: ${resp.status} ${await resp.text()}`);
  }
  return resp.json();
}

// Sube el respaldo a un solo archivo fijo (respaldos/notas-venta.json, o respaldos/cajita.json
// para la cajita) que se sobreescribe en cada corrida — el historial de commits del repo ya sirve como el historial de respaldos, sin
// ir acumulando un archivo nuevo por cada hora que pasa.
async function subirArchivoAGitHub(env, contenidoJson, ruta = "respaldos/notas-venta.json", mensaje = "Respaldo automático") {
  const rama = env.GITHUB_BRANCH || "main";
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${ruta}`;
  const headers = githubHeaders(env);

  // El API de GitHub exige el sha del archivo actual para poder actualizarlo (si no, piensa que
  // se quiere crear uno nuevo y truena si ya existe). En la primerísima corrida el archivo aún no
  // existe (404) y no hace falta mandar ningún sha.
  let shaActual;
  const respActual = await fetch(`${url}?ref=${rama}`, { headers });
  if (respActual.ok) {
    shaActual = (await respActual.json()).sha;
  } else if (respActual.status !== 404) {
    throw new Error(`No se pudo consultar el respaldo anterior en GitHub: ${respActual.status} ${await respActual.text()}`);
  }

  const resp = await fetch(url, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: `${mensaje} ${new Date().toISOString()}`,
      content: base64Utf8(contenidoJson),
      branch: rama,
      ...(shaActual ? { sha: shaActual } : {}),
    }),
  });
  if (!resp.ok) {
    throw new Error(`No se pudo subir el respaldo a GitHub: ${resp.status} ${await resp.text()}`);
  }
}

// ===================== Respaldo de archivos (PDFs y fotos) =====================
// El respaldo de datos (hacerRespaldo) guarda las URLs de los archivos, pero no su contenido —
// esos archivos viven en Supabase Storage. Esta parte copia el contenido real de cada archivo
// referenciado (orden de compra, evidencia de entrega, documentos adicionales, evidencia de
// devolución) al mismo repo de GitHub, bajo archivos/<bucket>/<nombre-del-archivo>, para no
// perderlos si algún día hay un problema con el Storage de Supabase (aparte de la base de datos).
//
// Para no volver a bajar/subir archivos que ya se respaldaron antes (son miles con los meses), se
// lleva un manifiesto (archivos/manifest.json) con la lista de los que ya están copiados. Cada
// corrida solo procesa los que falten, y como mucho MAX_ARCHIVOS_NUEVOS_POR_CORRIDA por vez — así
// una acumulación grande (ej. la primera vez que corre esto, con el historial completo del
// negocio) se va poniendo al día solita a lo largo de varias horas, en vez de intentar todo de
// un jalón y arriesgarse a que el Worker se quede sin tiempo.
const MAX_ARCHIVOS_NUEVOS_POR_CORRIDA = 20;

async function respaldarArchivos(env) {
  const faltantes = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GITHUB_TOKEN", "GITHUB_REPO"]
    .filter(k => !env[k]);
  if (faltantes.length) return; // el respaldo de datos ya avisa de esto; aquí nada más se omite

  const notas = await leerTablaSupabase(env, "notas_venta");
  const urlsReferenciadas = new Set();
  notas.forEach(nota => archivosReferenciadosEnNota(nota).forEach(u => urlsReferenciadas.add(u)));

  const manifest = await leerManifestArchivos(env);
  const yaRespaldados = new Set(manifest);

  const pendientes = [...urlsReferenciadas].filter(url => {
    const info = infoDeUrlStorage(url);
    return info && !yaRespaldados.has(`${info.bucket}/${info.nombreArchivo}`);
  });
  if (pendientes.length === 0) return;

  const nuevasClaves = [];
  for (const url of pendientes.slice(0, MAX_ARCHIVOS_NUEVOS_POR_CORRIDA)) {
    const info = infoDeUrlStorage(url);
    try {
      await copiarArchivoAGitHub(env, url, info);
      nuevasClaves.push(`${info.bucket}/${info.nombreArchivo}`);
    } catch (err) {
      // Un archivo que falle (ej. ya no existe, o pesa demasiado) no debe tumbar el resto — se
      // deja registrado en los Logs del Worker, y como no se agrega al manifiesto, se reintenta
      // solo en la próxima corrida.
      console.error(`No se pudo respaldar el archivo ${url}:`, err.message);
    }
  }

  if (nuevasClaves.length) {
    await guardarManifestArchivos(env, [...manifest, ...nuevasClaves]);
  }
}

// Junta todas las URLs de archivos que trae una nota, de cualquiera de sus 4 fuentes posibles.
function archivosReferenciadosEnNota(nota) {
  const urls = [];
  if (nota.orden_compra_url) urls.push(nota.orden_compra_url);
  if (nota.evidencia_entrega_url) urls.push(nota.evidencia_entrega_url);
  (nota.documentos_extra || []).forEach(d => { if (d.url) urls.push(d.url); });
  (nota.devoluciones || []).forEach(d => { if (d.evidenciaUrl) urls.push(d.evidenciaUrl); });
  return urls;
}

// Las URLs públicas de Supabase Storage siempre tienen esta forma:
// https://<proyecto>.supabase.co/storage/v1/object/public/<bucket>/<ruta-del-archivo>
function infoDeUrlStorage(url) {
  const m = String(url).match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
  if (!m) return null;
  return { bucket: m[1], nombreArchivo: decodeURIComponent(m[2]) };
}

function githubHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "refacciones-respaldo-worker",
  };
}

async function leerManifestArchivos(env) {
  const rama = env.GITHUB_BRANCH || "main";
  const resp = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/contents/archivos/manifest.json?ref=${rama}`, {
    headers: githubHeaders(env),
  });
  if (resp.status === 404) return [];
  if (!resp.ok) throw new Error(`No se pudo leer el manifiesto de archivos: ${resp.status} ${await resp.text()}`);
  const data = await resp.json();
  return JSON.parse(atob(data.content.replace(/\n/g, "")));
}

async function guardarManifestArchivos(env, lista) {
  const rama = env.GITHUB_BRANCH || "main";
  const ruta = "archivos/manifest.json";
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${ruta}`;
  const headers = githubHeaders(env);

  let shaActual;
  const respActual = await fetch(`${url}?ref=${rama}`, { headers });
  if (respActual.ok) shaActual = (await respActual.json()).sha;
  else if (respActual.status !== 404) {
    throw new Error(`No se pudo consultar el manifiesto anterior: ${respActual.status} ${await respActual.text()}`);
  }

  const resp = await fetch(url, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: `Actualiza manifiesto de archivos respaldados (${lista.length} en total)`,
      content: base64Utf8(JSON.stringify(lista, null, 2)),
      branch: rama,
      ...(shaActual ? { sha: shaActual } : {}),
    }),
  });
  if (!resp.ok) throw new Error(`No se pudo guardar el manifiesto de archivos: ${resp.status} ${await resp.text()}`);
}

// Descarga el archivo original de Supabase Storage (bucket público, no hace falta autenticarse) y
// lo sube tal cual a GitHub. Como el nombre de archivo ya es único (lo pone cada función de subida
// con fecha+aleatorio), nunca se está reemplazando uno existente — siempre es un archivo nuevo.
async function copiarArchivoAGitHub(env, urlOrigen, info) {
  const respArchivo = await fetch(urlOrigen);
  if (!respArchivo.ok) throw new Error(`No se pudo descargar el archivo original: ${respArchivo.status}`);
  const buffer = new Uint8Array(await respArchivo.arrayBuffer());

  const LIMITE_BYTES = 40 * 1024 * 1024; // 40MB, de sobra para fotos/PDFs normales de esta app
  if (buffer.length > LIMITE_BYTES) {
    throw new Error(`Archivo demasiado grande para respaldar (${buffer.length} bytes)`);
  }

  const rama = env.GITHUB_BRANCH || "main";
  const ruta = `archivos/${info.bucket}/${info.nombreArchivo}`;
  const resp = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/contents/${ruta}`, {
    method: "PUT",
    headers: { ...githubHeaders(env), "Content-Type": "application/json" },
    body: JSON.stringify({
      message: `Respalda archivo ${info.bucket}/${info.nombreArchivo}`,
      content: base64Utf8Bytes(buffer),
      branch: rama,
    }),
  });
  if (!resp.ok) throw new Error(`No se pudo subir el archivo a GitHub: ${resp.status} ${await resp.text()}`);
}

function base64Utf8Bytes(bytes) {
  const tamanoBloque = 0x8000;
  let binario = "";
  for (let i = 0; i < bytes.length; i += tamanoBloque) {
    binario += String.fromCharCode(...bytes.subarray(i, i + tamanoBloque));
  }
  return btoa(binario);
}

function base64Utf8(str) {
  // Por bloques de 32k para no reventar el límite de argumentos de fromCharCode cuando el
  // respaldo crezca (con el negocio creciendo, tarde o temprano pesa más que unos cuantos KB).
  const bytes = new TextEncoder().encode(str);
  const tamanoBloque = 0x8000;
  let binario = "";
  for (let i = 0; i < bytes.length; i += tamanoBloque) {
    binario += String.fromCharCode(...bytes.subarray(i, i + tamanoBloque));
  }
  return btoa(binario);
}

// ===================== Google Sheets: estado de cuenta por cliente =====================
// Por cada cliente que tenga configurado un "google_sheet_id" (campo opcional en Clientes), se
// reescribe su hoja con sus notas actuales — así el cliente ve, sin que nadie lo actualice a
// mano, si una nota se canceló/devolvió, sigue pendiente, ya se entregó o ya se pagó. Esto es lo
// que evita el problema original: cobrar algo que ya se había cancelado porque la hoja compartida
// se había quedado desactualizada.
async function sincronizarGoogleSheets(env) {
  if (!env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !env.GOOGLE_SERVICE_ACCOUNT_KEY) return; // opcional, sin configurar todavía

  const [clientesTabla, notasTabla] = await Promise.all([
    leerTablaSupabase(env, "clientes"),
    leerTablaSupabase(env, "notas_venta"),
  ]);
  const clientesConHoja = clientesTabla.filter(c => c.google_sheet_id);
  if (!clientesConHoja.length) return;

  const token = await obtenerTokenGoogle(env);

  for (const cliente of clientesConHoja) {
    const nombreCliente = (cliente.razon_social || cliente.clave || "").trim().toUpperCase();
    const notasCliente = notasTabla.filter(n => (n.cliente || "").trim().toUpperCase() === nombreCliente);
    try {
      await escribirHojaCliente(token, cliente.google_sheet_id, filasParaHojaCliente(notasCliente));
    } catch (err) {
      // Un cliente con la hoja mal compartida (o borrada) no debe tumbar la actualización de los
      // demás — se deja registrado en los Logs del Worker para revisarlo después.
      console.error(`No se pudo actualizar la hoja de "${nombreCliente}" (${cliente.google_sheet_id}):`, err.message);
    }
  }
}

// Una fila por pieza (igual que el desglose de Estado de cuenta dentro de la app), con el
// estatus bien claro — "Cancelada" incluida a propósito, en vez de desaparecer la nota, para que
// el cliente la vea y no la vaya a pagar por error.
function filasParaHojaCliente(notasCliente) {
  const encabezados = ["Folio", "Fecha", "Vehículo", "Descripción", "Cantidad", "Precio unitario", "Importe", "Estatus", "Pagado"];
  const filas = [encabezados];
  notasCliente
    .slice()
    .sort((a, b) => (a.fecha || "").localeCompare(b.fecha || ""))
    .forEach(nota => {
      const estatus = nota.cancelada ? "Cancelada" : (nota.estatus === "entregada" ? "Entregada" : "Pendiente");
      const items = Array.isArray(nota.items) ? nota.items : [];
      items.forEach(it => {
        const cantidad = Number(it.cantidad) || 0;
        const precio = Number(it.precioSinIva) || 0;
        filas.push([
          nota.folio_interno || "",
          nota.fecha || "",
          nota.vehiculo || "",
          it.descripcion || "",
          cantidad,
          precio,
          Number((cantidad * precio).toFixed(2)),
          estatus,
          nota.pagado ? "Sí" : "No",
        ]);
      });
    });
  return filas;
}

// Limpia la pestaña "Notas" (por si la corrida anterior dejó más filas de las que ahora hacen
// falta) y escribe el contenido actual de un jalón.
async function escribirHojaCliente(token, sheetId, filas) {
  const hoja = "Notas";
  const headers = { Authorization: `Bearer ${token}` };

  const respLimpiar = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(hoja + "!A1:Z5000")}:clear`,
    { method: "POST", headers }
  );
  if (!respLimpiar.ok) {
    throw new Error(`No se pudo limpiar la hoja antes de escribir: ${respLimpiar.status} ${await respLimpiar.text()}`);
  }

  const respEscribir = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(hoja + "!A1")}?valueInputOption=USER_ENTERED`,
    {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ values: filas }),
    }
  );
  if (!respEscribir.ok) {
    throw new Error(`No se pudo escribir en la hoja: ${respEscribir.status} ${await respEscribir.text()}`);
  }
}

// Google exige un token de acceso (OAuth2) para poder escribir, y para conseguirlo con una
// cuenta de servicio hay que armar y firmar un JWT con su llave privada (flujo estándar de
// Google, documentado en https://developers.google.com/identity/protocols/oauth2/service-account).
// Cloudflare Workers no tiene las librerías de Node para esto, pero sí trae el Web Crypto API
// (SubtleCrypto), que alcanza para firmar en RS256 sin depender de ningún paquete externo.
async function obtenerTokenGoogle(env) {
  const ahora = Math.floor(Date.now() / 1000);
  const encabezado = { alg: "RS256", typ: "JWT" };
  const reclamos = {
    iss: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: "https://oauth2.googleapis.com/token",
    iat: ahora,
    exp: ahora + 3600,
  };
  const sinFirmar = `${base64UrlJson(encabezado)}.${base64UrlJson(reclamos)}`;
  const firma = await firmarRS256(env.GOOGLE_SERVICE_ACCOUNT_KEY, sinFirmar);
  const jwt = `${sinFirmar}.${firma}`;

  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!resp.ok) {
    throw new Error(`No se pudo obtener el token de Google: ${resp.status} ${await resp.text()}`);
  }
  return (await resp.json()).access_token;
}

function base64UrlJson(obj) {
  return base64UrlBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function base64UrlBytes(bytes) {
  const tamanoBloque = 0x8000;
  let binario = "";
  for (let i = 0; i < bytes.length; i += tamanoBloque) {
    binario += String.fromCharCode(...bytes.subarray(i, i + tamanoBloque));
  }
  return btoa(binario).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function firmarRS256(llavePrivadaPem, datos) {
  const llave = await importarLlavePrivada(llavePrivadaPem);
  const firma = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, llave, new TextEncoder().encode(datos));
  return base64UrlBytes(new Uint8Array(firma));
}

async function importarLlavePrivada(pem) {
  // El secreto se guarda tal cual viene en el JSON de Google, con saltos de línea \n reales
  // (Cloudflare los conserva) o escapados como texto "\\n" (si se pegó de un solo renglón) —
  // cualquiera de los dos formatos se limpia igual, dejando solo el contenido en base64.
  const limpio = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "");
  const binario = atob(limpio);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
  return crypto.subtle.importKey("pkcs8", bytes.buffer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}
