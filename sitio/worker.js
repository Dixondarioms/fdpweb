// Pequeño programa de Cloudflare que atiende dos tipos de direcciones; todo lo demás lo sirven los archivos estáticos.
//  - /video/*: entrega los videos por partes ("Range"), algo que iPhone y Safari exigen para reproducirlos.
//  - /descargas/<clave>/: espacio privado para que un cliente descargue software. Los archivos están en el
//    almacenamiento R2 "fdp-descargas" (enlace DESCARGAS), dentro de una carpeta con el nombre de la clave.
//    Solo quien tiene el enlace con la clave puede verlos. Guía: sitio/descargas/LEEME.md
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/descargas/") || url.pathname === "/descargas") {
      return descargas(request, env, url);
    }
    return video(request, env);
  },
};

async function video(request, env) {
  const rango = request.headers.get("Range");
  const sinRango = new Request(request.url, { method: request.method, headers: { Accept: request.headers.get("Accept") || "*/*" } });
  const respuesta = await env.ASSETS.fetch(sinRango);
  if (!rango || respuesta.status !== 200) return respuesta;

  const datos = await respuesta.arrayBuffer();
  const total = datos.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(rango.trim());
  let inicio = m && m[1] !== "" ? Number(m[1]) : NaN;
  let fin = m && m[2] !== "" ? Number(m[2]) : total - 1;
  if (m && m[1] === "" && m[2] !== "") {
    inicio = Math.max(total - Number(m[2]), 0);
    fin = total - 1;
  }
  const cabeceras = new Headers(respuesta.headers);
  cabeceras.set("Accept-Ranges", "bytes");
  if (!m || Number.isNaN(inicio) || inicio >= total || fin < inicio) {
    cabeceras.set("Content-Range", `bytes */${total}`);
    cabeceras.delete("Content-Length");
    return new Response(null, { status: 416, headers: cabeceras });
  }
  fin = Math.min(fin, total - 1);
  cabeceras.set("Content-Range", `bytes ${inicio}-${fin}/${total}`);
  cabeceras.set("Content-Length", String(fin - inicio + 1));
  const cuerpo = request.method === "HEAD" ? null : datos.slice(inicio, fin + 1);
  return new Response(cuerpo, { status: 206, headers: cabeceras });
}

// ===== Descargas privadas =====

// Mismas protecciones que public/_headers (esas cabeceras no se aplican a lo que responde este programa),
// más: no aparecer en buscadores, no guardar copias y no enviar el enlace secreto a otros sitios.
const SEGURIDAD = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Cache-Control": "private, no-store",
};

// La clave es larga y al azar (la crea sitio/descargas/nuevo-enlace.py), así que no se puede adivinar.
const CLAVE = /^[A-Za-z0-9_-]{24,64}$/;
const INFO = "_info.json"; // datos internos del enlace (vencimiento y nota); nunca se muestra ni se descarga

async function descargas(request, env, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD", ...SEGURIDAD } });
  }
  const partes = url.pathname.split("/"); // ["", "descargas", clave, archivo...]
  const clave = partes[2] || "";
  if (!CLAVE.test(clave) || !env.DESCARGAS) return noExiste(env, url);

  let nombre = "";
  try {
    nombre = decodeURIComponent(partes.slice(3).join("/"));
  } catch {
    return noExiste(env, url);
  }
  if (partes.length === 3) {
    return new Response(null, { status: 301, headers: { Location: `/descargas/${clave}/`, ...SEGURIDAD } });
  }

  const info = await leerInfo(env, clave);
  if (info && info.vence && new Date() > new Date(`${info.vence}T23:59:59-04:00`)) {
    return pagina(410, "Este enlace venció", "Escríbenos y te enviamos uno nuevo.", [], { whatsapp: true });
  }

  if (nombre === "") return listado(env, clave, info);
  if (nombre === INFO || nombre.includes("..")) return noExiste(env, url);
  return archivo(request, env, `${clave}/${nombre}`, nombre);
}

async function leerInfo(env, clave) {
  const objeto = await env.DESCARGAS.get(`${clave}/${INFO}`);
  if (!objeto) return null;
  try {
    return await objeto.json();
  } catch {
    return null;
  }
}

async function listado(env, clave, info) {
  const archivos = [];
  let cursor;
  do {
    const lista = await env.DESCARGAS.list({ prefix: `${clave}/`, cursor });
    for (const o of lista.objects) {
      const nombre = o.key.slice(clave.length + 1);
      if (nombre && nombre !== INFO) archivos.push({ nombre, tamano: o.size });
    }
    cursor = lista.truncated ? lista.cursor : undefined;
  } while (cursor);
  if (archivos.length === 0 && !info) return noExiste(env);

  archivos.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  const titulo = (info && info.titulo) || "Tu descarga está lista";
  const texto = archivos.length
    ? "Este enlace es privado: no lo compartas. Si la descarga se corta, vuelve a pulsar el botón y tu navegador intentará continuar."
    : "Todavía estamos preparando los archivos. Vuelve a abrir este enlace más tarde.";
  const vence = info && info.vence ? `Disponible hasta el ${fecha(info.vence)}.` : "";
  return pagina(200, titulo, texto, archivos.map((a) => ({
    href: `/descargas/${clave}/${a.nombre.split("/").map(encodeURIComponent).join("/")}`,
    texto: `Descargar ${a.nombre} (${tamano(a.tamano)})`,
  })), { nota: vence });
}

async function archivo(request, env, ruta, nombre) {
  const datos = await env.DESCARGAS.head(ruta);
  if (datos === null) return noExiste(env);
  const total = datos.size;

  const cabeceras = new Headers(SEGURIDAD);
  cabeceras.set("ETag", datos.httpEtag);
  cabeceras.set("Accept-Ranges", "bytes");
  cabeceras.set("Content-Type", "application/octet-stream");
  const base = nombre.split("/").pop();
  cabeceras.set("Content-Disposition", `attachment; filename="${base.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(base)}`);

  // Para continuar una descarga cortada el navegador pide solo una parte ("Range"). Si el archivo cambió
  // desde que empezó (If-Range distinto), se entrega completo para no mezclar dos versiones.
  let rango = request.headers.get("Range");
  const siRango = request.headers.get("If-Range");
  if (siRango && siRango !== datos.httpEtag) rango = null;

  let inicio = 0;
  let fin = total - 1;
  if (rango) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rango.trim());
    if (m && m[1] === "" && m[2] !== "") {
      inicio = Math.max(total - Number(m[2]), 0);
    } else if (m && m[1] !== "") {
      inicio = Number(m[1]);
      if (m[2] !== "") fin = Math.min(Number(m[2]), total - 1);
    }
    if (!m || (m[1] === "" && m[2] === "") || inicio >= total || fin < inicio) {
      cabeceras.set("Content-Range", `bytes */${total}`);
      return new Response(null, { status: 416, headers: cabeceras });
    }
    cabeceras.set("Content-Range", `bytes ${inicio}-${fin}/${total}`);
  }
  cabeceras.set("Content-Length", String(fin - inicio + 1));
  const estado = rango ? 206 : 200;
  if (request.method === "HEAD" || total === 0) return new Response(null, { status: estado, headers: cabeceras });

  const objeto = await env.DESCARGAS.get(ruta, { range: { offset: inicio, length: fin - inicio + 1 } });
  if (objeto === null) return noExiste(env);
  return new Response(objeto.body, { status: estado, headers: cabeceras });
}

// Una clave que no existe se ve igual que cualquier página inexistente: no revela si hay descargas
async function noExiste(env) {
  const r = await env.ASSETS.fetch(new Request("https://fdpsoftware.org/404.html"));
  const cabeceras = new Headers(r.headers);
  for (const [k, v] of Object.entries(SEGURIDAD)) cabeceras.set(k, v);
  return new Response(r.body, { status: 404, headers: cabeceras });
}

function pagina(estado, titulo, texto, botones, { nota = "", whatsapp = false } = {}) {
  const e = escapar;
  const acciones = botones.map((b) => `        <a href="${e(b.href)}" class="btn btn--light descarga__btn" download>${e(b.texto)}</a>`);
  if (whatsapp || botones.length === 0) {
    acciones.push('        <a href="https://wa.me/584120846332?text=Hola%20FDP%20Software%2C%20necesito%20ayuda%20con%20una%20descarga." class="btn btn--ghost-light" target="_blank" rel="noopener">Escríbenos por WhatsApp</a>');
  }
  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(titulo)} | FDP Software</title>
  <meta name="robots" content="noindex, nofollow">
  <meta name="referrer" content="no-referrer">
  <link rel="icon" href="/img/favicon-48.png" type="image/png">
  <link rel="stylesheet" href="/css/styles.css?v=${VERSION_CSS}">
</head>
<body>
  <main class="hero page-404">
    <div class="slide__bg page-404__bg" aria-hidden="true"></div>
    <div class="page-404__content">
      <p class="slide__label">FDP Software · Descarga privada</p>
      <h1 class="slide__title">${e(titulo)}</h1>
      <p class="slide__text">${e(texto)}</p>
      <div class="slide__actions descarga__lista">
${acciones.join("\n")}
      </div>
${nota ? `      <p class="descarga__nota">${e(nota)}</p>\n` : ""}      <p class="descarga__nota">¿Dudas? Escríbenos a <a href="mailto:contacto@fdpsoftware.org">contacto@fdpsoftware.org</a>.</p>
    </div>
  </main>
</body>
</html>
`;
  return new Response(html, { status: estado, headers: { "Content-Type": "text/html; charset=utf-8", ...SEGURIDAD } });
}

// Debe coincidir con el ?v= de styles.css en las páginas (ver CLAUDE.md, "Versión de CSS y JS")
const VERSION_CSS = "20261210";

function escapar(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function tamano(bytes) {
  const u = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toLocaleString("es-VE", { maximumFractionDigits: i >= 3 ? 1 : 0 })} ${u[i]}`;
}

function fecha(iso) {
  const meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const [a, m, d] = iso.split("-").map(Number);
  return `${d} de ${meses[m - 1]} de ${a}`;
}
