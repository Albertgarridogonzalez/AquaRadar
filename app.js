"use strict";
const API = "https://europe-southwest1-aquaradar-zaorit.cloudfunctions.net/api";
const COL = { verde: "#16a34a", amarillo: "#eab308", rojo: "#dc2626", cliente: "#2563eb" };
const NIVEL = { verde: "Muy interesante", amarillo: "Interés medio", rojo: "Poco interés", cliente: "Ya es cliente" };
const ESTADOS = [["visitar", "Por visitar"], ["visitado", "Visitado"], ["interesado", "Interesado"], ["presupuesto", "Presupuesto"], ["ganado", "Ganado"], ["perdido", "Perdido"]];
const S = { comercial: localStorage.comercial || "laura", init: null, negocios: [], filtros: { verde: 1, amarillo: 1, rojo: 1, cliente: 1 }, sector: "", me: null, zonas: [], leads: [], ficha: null, chat: [] };
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = (n) => (n ?? 0).toLocaleString("es-ES", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
function toast(t, ms = 3200) { const e = $("#toast"); e.textContent = t; e.classList.add("on"); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove("on"), ms); }
function loading(t) { $("#loading").classList.toggle("hidden", !t); if (t) $("#loadingTxt").textContent = t; }
async function api(path, body, method) {
  const sep = path.includes("?") ? "&" : "?";
  const r = await fetch(`${API}${path}${sep}comercial=${S.comercial}`, {
    method: method || (body ? "POST" : "GET"),
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify({ ...body, comercial: S.comercial }) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}
const dist = (a, b, c, d) => { const R = 6371000, p1 = a * Math.PI / 180, p2 = c * Math.PI / 180; const x = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((d - b) * Math.PI / 360) ** 2; return Math.round(2 * R * Math.asin(Math.sqrt(x))); };
const comercialNombre = () => S.init?.comerciales.find((c) => c.id === S.comercial)?.nombre || S.comercial;

// ── Mapas ─────────────────────────────────────────────────────────
function baseMap(id, zoom = 16) {
  const m = L.map(id, { zoomControl: false }).setView([40.4203, -3.7058], zoom);
  L.control.zoom({ position: "bottomleft" }).addTo(m);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap", maxZoom: 19 }).addTo(m);
  return m;
}
const map = baseMap("map", 17);
const capa = L.layerGroup().addTo(map), capaZonas = L.layerGroup().addTo(map);
let meMarker, radioCircle;
map.on("click", () => $("#ficha").classList.remove("on"));

// ── Vistas ────────────────────────────────────────────────────────
let mapZ, mapR;
function vista(v) {
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  document.querySelectorAll(".view").forEach((s) => s.classList.toggle("on", s.id === "v-" + v));
  if (v === "zonas") { if (!mapZ) initZonas(); setTimeout(() => mapZ.invalidateSize(), 50); pintarZonas(); }
  if (v === "ruta") { if (!mapR) mapR = baseMap("mapR", 14); setTimeout(() => mapR.invalidateSize(), 50); }
  if (v === "crm") pintarCRM();
  if (v === "noticias" && !S.nz) cargarNoticiasZona();
  if (v === "panel") pintarPanel();
  if (v === "radar") setTimeout(() => map.invalidateSize(), 50);
}
$("#tabs").onclick = (e) => { const b = e.target.closest("button"); if (b) vista(b.dataset.v); };

// ── Arranque ──────────────────────────────────────────────────────
async function init() {
  loading("Conectando…");
  try {
    S.init = await api("/init");
    $("#comercial").innerHTML = S.init.comerciales.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
    $("#comercial").value = S.comercial;
    await cargarComercial();
  } catch (e) { toast("No se pudo conectar con el servidor: " + e.message, 6000); }
  loading(false);
  pintarFiltros();
  chatBienvenida();
  localizar(true);
}
async function cargarComercial() {
  [S.zonas, S.leads] = await Promise.all([api("/zonas"), api("/leads")]);
  S.zonas.forEach((z) => (z.anillo = JSON.parse(z.anillo || "[]")));
  $("#zonaSel").innerHTML = `<option value="">Buscar en mi zona…</option>` + S.zonas.map((z) => `<option value="${z.id}">${esc(z.nombre)}</option>`).join("");
  capaZonas.clearLayers();
  S.zonas.forEach((z) => L.polygon(z.anillo.map(([lo, la]) => [la, lo]), { color: z.color, weight: 2, fillOpacity: 0.05, dashArray: "6 4", interactive: false }).addTo(capaZonas));
}
$("#comercial").onchange = async (e) => { S.comercial = localStorage.comercial = e.target.value; loading("Cargando tu zona…"); await cargarComercial().catch((er) => toast(er.message)); loading(false); toast(`Hola, ${comercialNombre()}`); };

// ── Radar ─────────────────────────────────────────────────────────
function localizar(auto) {
  if (!navigator.geolocation) return buscarEn(map.getCenter().lat, map.getCenter().lng);
  loading("Detectando tu ubicación…");
  navigator.geolocation.getCurrentPosition(
    (p) => { S.me = [p.coords.latitude, p.coords.longitude]; buscarEn(...S.me, true); },
    () => { loading(false); if (auto) toast("Sin permiso de ubicación: busco en el centro del mapa"); buscarEn(map.getCenter().lat, map.getCenter().lng); },
    { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 });
}
async function buscarEn(lat, lon, esYo) {
  const radio = +$("#radio").value;
  if (meMarker) meMarker.remove(); if (radioCircle) radioCircle.remove();
  if (esYo) meMarker = L.marker([lat, lon], { icon: L.divIcon({ html: '<div class="me"></div>', className: "", iconSize: [24, 24] }), zIndexOffset: 1000 }).addTo(map);
  radioCircle = L.circle([lat, lon], { radius: radio, color: "#0f6fb3", weight: 1, fillOpacity: 0.03, interactive: false }).addTo(map);
  map.setView([lat, lon], radio <= 300 ? 17 : radio <= 500 ? 16 : 15);
  await ejecutarBusqueda({ lat, lon, radio }, lat, lon);
}
async function ejecutarBusqueda(body, lat, lon) {
  loading("Buscando negocios y puntuándolos…");
  try {
    const { negocios } = await api("/buscar", body);
    S.negocios = negocios.map((n) => ({ ...n, distancia: lat != null ? dist(lat, lon, n.lat, n.lon) : null }));
    pintarNegocios();
    if (!negocios.length) toast("No hay negocios en esta zona. Prueba con un radio mayor.");
  } catch (e) { toast(e.message, 6000); }
  loading(false);
}
$("#btnAqui").onclick = () => localizar();
$("#btnCentro").onclick = () => { const c = map.getCenter(); buscarEn(c.lat, c.lng); };
$("#zonaSel").onchange = (e) => {
  const z = S.zonas.find((x) => x.id === e.target.value); e.target.value = ""; if (!z) return;
  if (radioCircle) radioCircle.remove();
  const pol = L.polygon(z.anillo.map(([lo, la]) => [la, lo])); map.fitBounds(pol.getBounds(), { padding: [30, 30] });
  const c = pol.getBounds().getCenter();
  ejecutarBusqueda({ poligono: z.anillo }, S.me?.[0] ?? c.lat, S.me?.[1] ?? c.lng);
};
// ── Buscador de direcciones, locales y zonas ──────────────────────
let sugs = [], sugT, sugI = -1;
function etiquetaPhoton(p) {
  const calle = [p.street, p.housenumber].filter(Boolean).join(" ");
  const titulo = p.name || calle || p.city;
  const resto = [p.name ? calle : null, p.locality || p.district, p.city, p.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i && v !== titulo).join(", ");
  return { titulo, resto };
}
function pintarSugs() {
  const c = map.getCenter();
  $("#sug").innerHTML = sugs.map((s, i) => `<div data-i="${i}" class="${i === sugI ? "on" : ""}">${esc(s.titulo)}<small>${esc(s.resto)}</small></div>`).join("") +
    `<div class="g" data-g="1">🔎 Buscar «${esc($("#q").value)}» en Google</div>`;
  $("#sug").classList.toggle("hidden", !$("#q").value.trim());
}
$("#q").oninput = () => {
  clearTimeout(sugT); sugI = -1;
  const t = $("#q").value.trim();
  if (t.length < 3) { sugs = []; return pintarSugs(); }
  sugT = setTimeout(async () => {
    const c = map.getCenter();
    try {
      const j = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(t)}&limit=6&lat=${c.lat}&lon=${c.lng}&bbox=-18.5,27.5,4.6,44`).then((r) => r.json());
      sugs = j.features.map((f) => ({ ...etiquetaPhoton(f.properties), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], extent: f.properties.extent }));
    } catch { sugs = []; }
    pintarSugs();
  }, 250);
};
async function buscarGoogle() {
  const t = $("#q").value.trim(); if (!t) return;
  const c = map.getCenter();
  $("#sug").innerHTML = `<div class="muted">Buscando en Google…</div>`;
  try {
    const r = await api(`/lugares?q=${encodeURIComponent(t)}&lat=${c.lat.toFixed(4)}&lon=${c.lng.toFixed(4)}`);
    sugs = r.map((p) => ({ titulo: p.nombre, resto: [p.tipo, p.direccion].filter(Boolean).join(" · "), lat: p.lat, lon: p.lon, placeId: p.id }));
    sugI = sugs.length ? 0 : -1; pintarSugs();
    if (!sugs.length) $("#sug").innerHTML = `<div class="muted">No se ha encontrado nada.</div>`;
  } catch (e) { $("#sug").innerHTML = `<div class="muted">${esc(e.message)}</div>`; }
}
function irA(s) {
  $("#sug").classList.add("hidden"); $("#q").value = s.titulo; $("#q").blur();
  if (s.extent) { // zona (barrio, ciudad...): se ajusta el radio a su tamaño
    const [w, n, e, so] = s.extent; const d = dist(n, w, so, e) / 2;
    $("#radio").value = d > 650 ? "800" : d > 400 ? "500" : "300";
  }
  buscarEn(s.lat, s.lon).then(() => {
    if (s.placeId) { const n = S.negocios.find((x) => x.id === s.placeId); if (n) abrirFicha(n); }
  });
}
$("#sug").onmousedown = (e) => {
  e.preventDefault();
  const d = e.target.closest("[data-i],[data-g]"); if (!d) return;
  if (d.dataset.g) buscarGoogle(); else irA(sugs[+d.dataset.i]);
};
$("#q").onkeydown = (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sugI = Math.max(-1, Math.min(sugs.length - 1, sugI + (e.key === "ArrowDown" ? 1 : -1))); pintarSugs(); }
  if (e.key === "Enter") { e.preventDefault(); if (sugI >= 0 && sugs[sugI]) irA(sugs[sugI]); else buscarGoogle(); }
  if (e.key === "Escape") $("#sug").classList.add("hidden");
};
$("#q").onblur = () => setTimeout(() => $("#sug").classList.add("hidden"), 150);
$("#q").onfocus = () => { if ($("#q").value.trim()) pintarSugs(); };

function visibles() { return S.negocios.filter((n) => S.filtros[n.score.nivel] && (!S.sector || n.sector === S.sector)); }
function pintarFiltros() {
  const sect = S.init ? Object.entries(S.init.sectores) : [];
  $("#filters").innerHTML = Object.keys(COL).map((k) => `<span class="chip ${S.filtros[k] ? "" : "off"}" data-f="${k}"><i style="background:${COL[k]}"></i>${NIVEL[k]}</span>`).join("") +
    `<select id="fSector" class="chip"><option value="">Todos los sectores</option>${sect.map(([k, v]) => `<option value="${k}" ${S.sector === k ? "selected" : ""}>${esc(v.label)}</option>`).join("")}</select>`;
  $("#filters").onclick = (e) => { const c = e.target.closest("[data-f]"); if (!c) return; S.filtros[c.dataset.f] ^= 1; pintarFiltros(); pintarNegocios(); };
  $("#fSector").onchange = (e) => { S.sector = e.target.value; pintarNegocios(); };
}
function pintarNegocios() {
  capa.clearLayers();
  const vs = visibles();
  [...vs].reverse().forEach((n) => {
    L.circleMarker([n.lat, n.lon], { radius: n.score.nivel === "verde" ? 11 : n.score.nivel === "cliente" ? 10 : 8, color: "#fff", weight: 2, fillColor: COL[n.score.nivel], fillOpacity: 0.95, bubblingMouseEvents: false })
      .bindTooltip(`${n.nombre} · ${n.score.total}`).on("click", () => abrirFicha(n)).addTo(capa);
  });
  const c = (k) => S.negocios.filter((n) => n.score.nivel === k).length;
  $("#stats").innerHTML = `<b>${S.negocios.length}</b> negocios · <span style="color:${COL.verde}">● ${c("verde")}</span> <span style="color:${COL.amarillo}">● ${c("amarillo")}</span> <span style="color:${COL.rojo}">● ${c("rojo")}</span> <span style="color:${COL.cliente}">● ${c("cliente")} clientes</span>`;
  $("#list").innerHTML = vs.map((n, i) => `<div class="li" data-i="${S.negocios.indexOf(n)}"><div class="sc" style="background:${COL[n.score.nivel]}">${n.score.total}</div><div><b>${esc(n.nombre)}</b><small>${esc(n.tipo)} · ${n.distancia != null ? n.distancia + " m" : ""}${n.competencia ? " · ⚠️ competencia" : ""}</small></div></div>`).join("") || `<p class="muted" style="padding:14px">Sin resultados con estos filtros.</p>`;
}
$("#list").onclick = (e) => { const li = e.target.closest(".li"); if (!li) return; const n = S.negocios[+li.dataset.i]; map.setView([n.lat, n.lon], 18); abrirFicha(n); };
$("#listToggle").onclick = () => $("#list").classList.toggle("on");

// ── Ficha ─────────────────────────────────────────────────────────
async function abrirFicha(n) {
  const p = $("#ficha");
  S.ficha = { ...n, cargando: true };
  p.innerHTML = cabecera(n) + `<div class="pb"><div class="skel"></div><div class="skel" style="width:70%"></div><div class="skel"></div><p class="muted">Consultando Google, el Catastro y la IA…</p></div>`;
  p.classList.add("on"); p.scrollTop = 0;
  try {
    const f = await api(`/ficha?id=${encodeURIComponent(n.id)}`);
    f.distancia = n.distancia; S.ficha = f;
    const i = S.negocios.findIndex((x) => x.id === f.id); if (i >= 0) { S.negocios[i].score = f.score; pintarNegocios(); }
    pintarFicha("resumen");
  } catch (e) { p.querySelector(".pb").innerHTML = `<div class="box">No se pudo cargar la ficha: ${esc(e.message)}</div>`; }
}
function cabecera(f, tab) {
  return `<div class="ph"><button class="x sm" onclick="document.getElementById('ficha').classList.remove('on')">✕</button>
  <span class="tag" style="background:${COL[f.score.nivel]}">${NIVEL[f.score.nivel]} · ${f.score.total}/100</span>
  <h2>${esc(f.nombre)}</h2><div class="muted">${esc(f.tipo)}${f.distancia != null ? " · a " + f.distancia + " m" : ""}</div>
  ${tab ? `<div class="ptabs">${[["resumen", "Resumen"], ["noticias", "📰 Noticias"], ["contactar", "✉️ Contactar"], ["crm", "📋 Seguimiento"]].map(([k, v]) => `<button data-t="${k}" class="${tab === k ? "on" : ""}">${v}</button>`).join("")}</div>` : ""}</div>`;
}
function pintarFicha(tab) {
  const f = S.ficha, p = $("#ficha");
  const lead = S.leads.find((l) => l.placeId === f.id);
  let body = "";
  if (tab === "resumen") {
    const c = f.catastro;
    body = `
    ${f.ia?.argumento ? `<div class="box ai"><b>💡 Por qué visitarle</b><br>${esc(f.ia.argumento)}${f.ia.preguntas?.length ? `<br><br><b>Preguntas para la visita</b><ul style="margin:4px 0 0;padding-left:18px">${f.ia.preguntas.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}</div>` : ""}
    <div class="sec">Puntuación explicada</div>
    ${f.score.partes.map((x) => `<div class="score"><span>${x.clave}</span><div class="bar"><i style="width:${x.max ? Math.max(0, x.puntos) / x.max * 100 : 100}%;background:${x.puntos < 0 ? COL.rojo : COL.verde}"></i></div><b style="text-align:right">${x.puntos > 0 ? "+" : ""}${x.puntos}</b></div><div class="muted" style="font-size:12px;margin:-2px 0 6px 116px">${esc(x.motivo)}</div>`).join("")}
    <div class="sec">Contacto <span class="badge">Google</span></div>
    <div class="kv"><span>Dirección</span><span>${esc(f.direccion)}</span></div>
    <div class="kv"><span>Teléfono</span><span>${f.telefono ? `<a href="tel:${esc(f.telefonoInt || f.telefono)}">${esc(f.telefono)}</a>` : "—"}</span></div>
    <div class="kv"><span>Web</span><span>${f.web ? `<a href="${esc(f.web)}" target="_blank" rel="noopener">${esc(f.web.replace(/^https?:\/\/(www\.)?/, "").slice(0, 34))}</a>` : "—"}</span></div>
    <div class="kv"><span>Valoración</span><span>${f.valoracion ? `⭐ ${f.valoracion} (${f.reseñas} reseñas)` : "—"}</span></div>
    ${f.horario?.length ? `<details><summary class="muted" style="cursor:pointer;margin:6px 0">Horario</summary>${f.horario.map((h) => `<div style="font-size:13px">${esc(h)}</div>`).join("")}</details>` : ""}
    <div class="sec">Edificio <span class="badge">Catastro</span></div>
    ${c ? `<div class="kv"><span>Uso</span><span>${esc(c.uso)}</span></div>
    <div class="kv"><span>Superficie del edificio</span><span>${c.superficie ? c.superficie.toLocaleString("es-ES") + " m²" : "—"}</span></div>
    <div class="kv"><span>Locales / viviendas</span><span>${c.locales ?? "—"} / ${c.viviendas ?? 0}</span></div>
    <div class="kv"><span>Año de construcción</span><span>${esc(c.año || "—")}</span></div>
    <div class="kv"><span>Referencia catastral</span><span><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.referencia)}</a></span></div>` : `<p class="muted">El Catastro no devuelve datos para este punto.</p>`}
    <div class="sec">Estimación y propuesta <span class="badge">precios de prueba</span></div>
    <div class="kv"><span>Local estimado</span><span>${f.estimacion.m2 ? f.estimacion.m2.toLocaleString("es-ES") + " m²" : "—"}</span></div>
    <div class="kv"><span>Empleados estimados</span><b>${f.estimacion.empleados} <small class="muted">(${esc(f.estimacion.fuente)})</small></b></div>
    <div class="kv"><span>Proveedor actual</span><span>${f.competencia ? "⚠️ " + esc(f.competencia) : "No se le conoce"} <span class="badge">prueba</span></span></div>
    ${f.propuesta.lineas.map((l) => `<div class="kv"><span>${l.cantidad} × ${esc(l.producto)}</span><span>${eur(l.importe)}</span></div>`).join("")}
    <div class="kv"><span><b>Ingreso potencial</b><br><small class="muted">con tarifas orientativas</small></span><b style="color:${COL.verde}">${eur(f.propuesta.totalMes)}/mes · ${eur(f.propuesta.totalMes * 12)}/año</b></div>
    ${f.parecidos?.length ? `<div class="sec">Clientes parecidos <span class="badge">prueba</span></div>${f.parecidos.map((c) => `<div class="kv"><span>${esc(c.nombre)}</span><span>${c.empleados} empl. · ${c.botellonesMes} bot./mes · desde ${c.desde}</span></div>`).join("")}` : ""}
    <p class="note">Nombre, contacto y valoración: Google Places. Edificio: Catastro (sede electrónica, datos públicos). Empleados y propuesta: estimación por superficie y sector. Proveedor actual y clientes: base de datos de prueba.</p>`;
  }
  if (tab === "noticias") body = `<div id="newsBox"><div class="skel"></div><div class="skel" style="width:60%"></div><p class="muted">Gemini está buscando en Google noticias de este negocio y su zona…</p></div>`;
  if (tab === "contactar") body = `<p class="muted">La IA redacta el primer contacto con los datos de la ficha${f.gancho ? " y la noticia más reciente" : ""}.</p>
    <div class="row2"><button class="pri" data-b="email">✉️ Correo</button><button data-b="llamada">📞 Guion de llamada</button><button data-b="whatsapp">💬 WhatsApp</button></div>
    <textarea id="borrador" placeholder="Elige un formato…"></textarea>
    <div class="row2"><button id="copiar">📋 Copiar</button>${f.telefonoInt ? `<a class="btn" href="https://wa.me/${esc(f.telefonoInt.replace(/\D/g, ""))}" target="_blank" rel="noopener">Abrir WhatsApp</a>` : ""}</div>`;
  if (tab === "crm") body = `<div class="kv"><span>Estado</span><select id="lEstado">${ESTADOS.map(([k, v]) => `<option value="${k}" ${lead?.estado === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
    <div class="kv"><span>Próxima acción</span><input type="date" id="lFecha" value="${esc(lead?.proximaAccion || "")}"></div>
    <div class="sec">Notas</div><textarea id="lNota" style="min-height:120px" placeholder="Con quién hablaste, qué necesita…">${esc(lead?.nota || "")}</textarea>
    <div class="row2"><button class="pri" id="lGuardar">💾 Guardar en mis oportunidades</button>${lead ? `<button id="lBorrar">🗑️ Quitar</button>` : ""}</div>`;
  p.innerHTML = cabecera(f, tab) + `<div class="pb">${body}</div>
   <div class="acts"><a class="btn" href="https://www.google.com/maps/dir/?api=1&destination=${f.lat},${f.lon}" target="_blank" rel="noopener">🧭 Ir</a>${f.telefono ? `<a class="btn" href="tel:${esc(f.telefonoInt || f.telefono)}">📞 Llamar</a>` : ""}<button class="pri" id="aRuta">${lead ? "✅ En seguimiento" : "⭐ A mi ruta"}</button></div>`;
  p.querySelectorAll(".ptabs button").forEach((b) => (b.onclick = () => pintarFicha(b.dataset.t)));
  $("#aRuta").onclick = () => guardarLead({ estado: lead?.estado || "visitar" }).then(() => pintarFicha(tab));
  if (tab === "noticias") cargarNoticias();
  if (tab === "contactar") {
    p.querySelectorAll("[data-b]").forEach((b) => (b.onclick = async () => {
      $("#borrador").value = "Redactando…";
      try { $("#borrador").value = (await api("/borrador", { tipo: b.dataset.b, ficha: f, comercial: comercialNombre() })).texto; } catch (e) { $("#borrador").value = e.message; }
    }));
    $("#copiar").onclick = () => { navigator.clipboard.writeText($("#borrador").value); toast("Copiado"); };
  }
  if (tab === "crm") {
    $("#lGuardar").onclick = () => guardarLead({ estado: $("#lEstado").value, proximaAccion: $("#lFecha").value, nota: $("#lNota").value }).then(() => toast("Guardado en tus oportunidades"));
    if ($("#lBorrar")) $("#lBorrar").onclick = async () => { await api(`/leads?id=${lead.id}`, null, "DELETE"); S.leads = S.leads.filter((l) => l !== lead); pintarFicha("crm"); };
  }
}
async function guardarLead(extra) {
  const f = S.ficha;
  const l = await api("/leads", { id: f.id, placeId: f.id, nombre: f.nombre, sector: f.sector, tipo: f.tipo, direccion: f.direccion, telefono: f.telefono, lat: f.lat, lon: f.lon, potencialMes: f.propuesta?.totalMes, score: f.score.total, ...extra });
  S.leads = [...S.leads.filter((x) => x.id !== l.id), l];
  toast("⭐ Añadido a tus oportunidades y a la ruta");
}
async function cargarNoticias() {
  const f = S.ficha;
  try {
    const n = f.noticias || (f.noticias = await api("/noticias", { id: f.id, nombre: f.nombre, direccion: f.direccion, web: f.web }));
    if (n.gancho) f.gancho = n.gancho;
    const box = $("#newsBox"); if (!box) return;
    box.innerHTML = `<div class="box ai"><b>📰 En resumen</b><br>${esc(n.resumen)}${n.gancho ? `<br><br><b>Para abrir la llamada:</b> «${esc(n.gancho)}»` : ""}</div>
      <div class="nzlist" style="grid-template-columns:1fr">${(n.noticias || []).map(tarjetaNoticia).join("")}</div>
      <p class="note">Noticias reales de Google News y de la web, analizadas por Gemini. La IA no escribe titulares: solo valora los publicados.</p>`;
  } catch (e) { const box = $("#newsBox"); if (box) box.innerHTML = `<div class="box">No se pudieron buscar noticias: ${esc(e.message)}</div>`; }
}

// ── Noticias de la zona ───────────────────────────────────────────
function relColor(r) { return r >= 75 ? COL.verde : r >= 50 ? COL.amarillo : "#94a3b8"; }
function tarjetaNoticia(n) {
  return `<div class="nz ${n.demo ? "demo" : ""}">
    <div><span class="rel" style="background:${relColor(n.relevancia)}">${n.relevancia}</span> <span class="badge">${esc(n.tipo)}</span> ${n.demo ? '<span class="badge" style="background:#f3e8ff;color:#7e22ce">demo</span>' : ""} <small class="muted">${esc(n.medio || "")} · ${esc(n.fecha || "")}</small></div>
    <div class="t">${n.url ? `<a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.titulo)}</a>` : esc(n.titulo)}</div>
    ${n.oportunidad ? `<div class="o">💡 ${esc(n.oportunidad)}</div>` : ""}
    ${n.accion ? `<div class="a">👉 ${esc(n.accion)}</div>` : ""}</div>`;
}
function pintarNoticiasZona() {
  const r = S.nz; if (!r) return;
  const tipo = $("#nzTipo").value, demo = $("#nzDemo").checked;
  const l = r.lugar;
  $("#nzLugar").textContent = [l.barrio, l.distrito, l.ciudad].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" · ") + ` · ${r.revisadas} noticias revisadas`;
  const lista = [...r.noticias, ...(demo ? r.demo : [])].filter((n) => !tipo || n.tipo === tipo).sort((a, b) => b.relevancia - a.relevancia);
  $("#nzList").innerHTML = lista.map(tarjetaNoticia).join("") || `<p class="muted">No hay noticias con oportunidad comercial en esta zona estos días.</p>`;
}
async function cargarNoticiasZona() {
  const c = S.me || [map.getCenter().lat, map.getCenter().lng];
  $("#nzList").innerHTML = `<div class="card"><div class="skel"></div><div class="skel" style="width:60%"></div><p class="muted">Leyendo medios locales y analizando con IA…</p></div>`;
  try { S.nz = await api(`/noticiasZona?lat=${c[0].toFixed(5)}&lon=${c[1].toFixed(5)}`); pintarNoticiasZona(); }
  catch (e) { $("#nzList").innerHTML = `<div class="box">No se pudieron cargar las noticias: ${esc(e.message)}</div>`; }
}
$("#nzAct").onclick = cargarNoticiasZona;
$("#nzDemo").onchange = pintarNoticiasZona;
$("#nzTipo").onchange = pintarNoticiasZona;

// ── Zonas ─────────────────────────────────────────────────────────
let barrioModo = false, barriosSel = [], capaZ, capaSel;
function initZonas() {
  mapZ = baseMap("mapZ", 14);
  capaZ = L.layerGroup().addTo(mapZ); capaSel = L.layerGroup().addTo(mapZ);
  if (S.me) mapZ.setView(S.me, 14); else mapZ.setView(map.getCenter(), 14);
  mapZ.pm.setLang("es");
  mapZ.on("pm:create", async (e) => {
    const ring = e.layer.getLatLngs()[0].map((p) => [+p.lng.toFixed(6), +p.lat.toFixed(6)]);
    e.layer.remove();
    const nombre = prompt("Nombre de la zona:", `Zona ${S.zonas.length + 1}`); if (!nombre) return;
    await guardarZona({ nombre, tipo: "dibujo", anillo: ring });
  });
  mapZ.on("click", async (e) => {
    if (!barrioModo) return;
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${e.latlng.lat}&lon=${e.latlng.lng}&format=jsonv2&zoom=14&polygon_geojson=1&polygon_threshold=0.0002&accept-language=es`).then((r) => r.json());
      const g = r.geojson; if (!g || !/Polygon/.test(g.type)) return toast("Aquí no hay un barrio delimitado; prueba a dibujar la zona.");
      const ring = g.type === "Polygon" ? g.coordinates[0] : g.coordinates.sort((a, b) => b[0].length - a[0].length)[0][0];
      const i = barriosSel.findIndex((b) => b.id === r.place_id);
      if (i >= 0) barriosSel.splice(i, 1); else barriosSel.push({ id: r.place_id, nombre: r.name || r.display_name.split(",")[0], ring });
      capaSel.clearLayers();
      barriosSel.forEach((b) => L.polygon(b.ring.map(([lo, la]) => [la, lo]), { color: "#f97316", weight: 2, fillOpacity: 0.25 }).bindTooltip(b.nombre, { permanent: true, direction: "center", className: "" }).addTo(capaSel));
    } catch { toast("No se pudo consultar el barrio"); }
  });
}
async function guardarZona(z) {
  const colores = ["#0f6fb3", "#7c3aed", "#db2777", "#059669", "#ea580c"];
  const r = await api("/zonas", { ...z, color: colores[S.zonas.length % colores.length] });
  r.anillo = JSON.parse(r.anillo); S.zonas.push(r);
  await cargarComercial(); pintarZonas(); toast(`Zona «${r.nombre}» guardada`);
}
function pintarZonas() {
  if (!mapZ) return;
  capaZ.clearLayers();
  S.zonas.forEach((z) => L.polygon(z.anillo.map(([lo, la]) => [la, lo]), { color: z.color, weight: 2, fillOpacity: 0.15 }).bindTooltip(z.nombre).addTo(capaZ));
  $("#zonasList").innerHTML = S.zonas.map((z) => `<li><i style="background:${z.color}"></i><b>${esc(z.nombre)}</b><small class="muted">${z.tipo === "barrio" ? "barrios" : "dibujada"}</small><button class="sm" data-ver="${z.id}">👁️</button><button class="sm pri" data-buscar="${z.id}">🔎</button><button class="sm" data-del="${z.id}">🗑️</button></li>`).join("") || `<li class="muted">Aún no tienes zonas.</li>`;
}
$("#zonasList").onclick = async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  const id = b.dataset.ver || b.dataset.buscar || b.dataset.del, z = S.zonas.find((x) => x.id === id);
  if (b.dataset.ver) mapZ.fitBounds(L.polygon(z.anillo.map(([lo, la]) => [la, lo])).getBounds());
  if (b.dataset.buscar) { vista("radar"); $("#zonaSel").value = id; $("#zonaSel").onchange({ target: $("#zonaSel") }); }
  if (b.dataset.del && confirm(`¿Borrar la zona «${z.nombre}»?`)) { await api(`/zonas?id=${id}`, null, "DELETE"); S.zonas = S.zonas.filter((x) => x.id !== id); await cargarComercial(); pintarZonas(); }
};
$("#btnDibujar").onclick = () => { barrioFin(); mapZ.pm.enableDraw("Polygon", { snappable: true, finishOn: "dblclick" }); toast("Toca el mapa para marcar los vértices. Toca el primer punto para cerrar."); };
$("#btnBarrios").onclick = () => { barrioModo = true; barriosSel = []; capaSel.clearLayers(); $("#barrioHint").classList.remove("hidden"); };
function barrioFin() { barrioModo = false; $("#barrioHint").classList.add("hidden"); capaSel?.clearLayers(); }
$("#btnCancelarBarrios").onclick = barrioFin;
$("#btnGuardarBarrios").onclick = async () => {
  if (!barriosSel.length) return toast("Toca algún barrio primero");
  // Se une la selección en un único contorno (envolvente convexa) para buscar dentro
  const pts = barriosSel.flatMap((b) => b.ring);
  const hull = convexHull(pts);
  const nombre = prompt("Nombre de la zona:", barriosSel.map((b) => b.nombre).join(" + ").slice(0, 60)); if (!nombre) return;
  await guardarZona({ nombre, tipo: "barrio", anillo: hull.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]) });
  barrioFin();
};
function convexHull(p) {
  p = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const x of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], x) <= 0) lo.pop(); lo.push(x); }
  for (const x of p.reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], x) <= 0) up.pop(); up.push(x); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// ── CRM ───────────────────────────────────────────────────────────
function pintarCRM() {
  const total = S.leads.filter((l) => !["perdido"].includes(l.estado)).reduce((a, l) => a + (l.potencialMes || 0), 0);
  $("#crmResumen").textContent = `${S.leads.length} oportunidades · ${eur(total)}/mes en juego`;
  $("#kanban").innerHTML = ESTADOS.map(([k, v]) => {
    const ls = S.leads.filter((l) => l.estado === k);
    return `<div class="col"><h3>${v}<span class="muted">${ls.length}</span></h3>${ls.map((l) => `<div class="card" data-id="${l.id}"><b>${esc(l.nombre)}</b><span class="muted">${esc(S.init?.sectores[l.sector]?.label || l.sector)}${l.potencialMes ? " · " + eur(l.potencialMes) + "/mes" : ""}</span>${l.proximaAccion ? `<div>📅 ${esc(l.proximaAccion)}</div>` : ""}${l.nota ? `<div class="muted" style="margin-top:4px">${esc(l.nota.slice(0, 90))}</div>` : ""}<select data-mv="${l.id}">${ESTADOS.map(([e, n]) => `<option value="${e}" ${e === k ? "selected" : ""}>${n}</option>`).join("")}</select></div>`).join("")}</div>`;
  }).join("");
}
$("#kanban").onchange = async (e) => {
  const id = e.target.dataset.mv; if (!id) return;
  const l = S.leads.find((x) => x.id === id); l.estado = e.target.value;
  await api("/leads", l).catch((er) => toast(er.message)); pintarCRM();
};
$("#kanban").onclick = (e) => {
  const c = e.target.closest(".card"); if (!c || e.target.tagName === "SELECT") return;
  const l = S.leads.find((x) => x.id === c.dataset.id); if (!l?.placeId) return toast("Oportunidad de ejemplo sin ficha de Google");
  vista("radar"); map.setView([l.lat, l.lon], 18);
  abrirFicha({ id: l.placeId, nombre: l.nombre, tipo: l.tipo, score: { nivel: "verde", total: l.score || 0, partes: [] } });
};

// ── Ruta ──────────────────────────────────────────────────────────
let capaR;
$("#btnRuta").onclick = () => {
  const origen = S.me || [map.getCenter().lat, map.getCenter().lng];
  let pend = S.leads.filter((l) => ["visitar", "interesado"].includes(l.estado) && l.lat);
  if (!pend.length) return toast("Añade negocios con «⭐ A mi ruta» desde el radar");
  // Vecino más cercano
  const orden = []; let cur = origen;
  while (pend.length && orden.length < 10) {
    pend.sort((a, b) => dist(cur[0], cur[1], a.lat, a.lon) - dist(cur[0], cur[1], b.lat, b.lon));
    const n = pend.shift(); n._d = dist(cur[0], cur[1], n.lat, n.lon); orden.push(n); cur = [n.lat, n.lon];
  }
  if (capaR) capaR.remove(); capaR = L.layerGroup().addTo(mapR);
  const pts = [origen, ...orden.map((o) => [o.lat, o.lon])];
  L.polyline(pts, { color: "#0f6fb3", weight: 4, dashArray: "8 6" }).addTo(capaR);
  L.marker(origen, { icon: L.divIcon({ html: '<div class="me"></div>', className: "", iconSize: [24, 24] }) }).addTo(capaR);
  orden.forEach((o, i) => L.marker([o.lat, o.lon], { icon: L.divIcon({ html: `<div style="background:#0f6fb3;color:#fff;border-radius:50%;width:26px;height:26px;display:flex;align-items:center;justify-content:center;font-weight:700;border:2px solid #fff">${i + 1}</div>`, className: "", iconSize: [26, 26] }) }).bindTooltip(o.nombre).addTo(capaR));
  mapR.fitBounds(L.latLngBounds(pts), { padding: [40, 40] });
  const km = orden.reduce((a, o) => a + o._d, 0) / 1000;
  $("#rutaList").innerHTML = orden.map((o) => `<li><b>${esc(o.nombre)}</b><small class="muted">${o._d} m</small></li>`).join("") + `<p class="muted">Total aproximado: ${km.toFixed(1)} km a pie (${Math.round(km * 12)} min) + visitas.</p>`;
  const wp = orden.slice(0, -1).map((o) => `${o.lat},${o.lon}`).join("|"), last = orden[orden.length - 1];
  $("#btnGmaps").href = `https://www.google.com/maps/dir/?api=1&origin=${origen[0]},${origen[1]}&destination=${last.lat},${last.lon}&travelmode=walking${wp ? "&waypoints=" + encodeURIComponent(wp) : ""}`;
};

// ── Panel ─────────────────────────────────────────────────────────
function barras(el, filas, color) {
  const max = Math.max(1, ...filas.map((f) => f[1]));
  $(el).innerHTML = filas.map(([k, v, t]) => `<div class="hb"><span>${esc(k)}</span><div class="bar"><i style="width:${v / max * 100}%;background:${color}"></i></div><b style="text-align:right">${t ?? v}</b></div>`).join("") || `<p class="muted">Sin datos todavía.</p>`;
}
function pintarPanel() {
  const verdes = S.negocios.filter((n) => n.score.nivel === "verde");
  const abiertas = S.leads.filter((l) => !["ganado", "perdido"].includes(l.estado));
  const ganadas = S.leads.filter((l) => l.estado === "ganado");
  const misClientes = (S.init?.clientes || []).filter((c) => c.comercial === S.comercial);
  $("#kpis").innerHTML = [
    [S.negocios.length, "negocios en el radar"], [verdes.length, "muy interesantes"],
    [abiertas.length, "oportunidades abiertas"], [eur(abiertas.reduce((a, l) => a + (l.potencialMes || 0), 0)), "potencial abierto al mes"],
    [ganadas.length, "ganadas"], [misClientes.length, "clientes en tu cartera (prueba)"],
  ].map(([v, t]) => `<div class="kpi"><b>${v}</b><small>${t}</small></div>`).join("");
  barras("#embudo", ESTADOS.map(([k, v]) => [v, S.leads.filter((l) => l.estado === k).length]), "#0f6fb3");
  const sect = S.init?.sectores || {};
  barras("#radarSect", Object.keys(sect).map((k) => [sect[k].label, S.negocios.filter((n) => n.sector === k).length]).filter((f) => f[1]).sort((a, b) => b[1] - a[1]), "#16a34a");
  barras("#cartera", Object.keys(sect).map((k) => { const cs = (S.init?.clientes || []).filter((c) => c.sector === k); return [sect[k].label, cs.length, cs.length ? `${cs.length} · ${Math.round(cs.reduce((a, c) => a + c.botellonesMes, 0) / cs.length)} bot.` : 0]; }).filter((f) => f[1]), "#7c3aed");
  $("#proximas").innerHTML = S.leads.filter((l) => l.proximaAccion && !["ganado", "perdido"].includes(l.estado)).sort((a, b) => a.proximaAccion.localeCompare(b.proximaAccion)).slice(0, 8)
    .map((l) => `<li>📅 <b>${esc(l.proximaAccion)}</b> · ${esc(l.nombre)} <span class="muted">(${ESTADOS.find((e) => e[0] === l.estado)?.[1]})</span></li>`).join("") || `<li class="muted">Nada pendiente.</li>`;
}

// ── Chat ──────────────────────────────────────────────────────────
function md(t) { return esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|\n)\s*[*-] /g, "$1• "); }
function msg(rol, texto) { S.chat.push({ rol, texto }); const d = document.createElement("div"); d.className = "msg " + rol; d.innerHTML = md(texto); $("#chatBody").append(d); $("#chatBody").scrollTop = 1e9; return d; }
function chatBienvenida() {
  msg("ia", `Hola, soy Aqua. Conozco los negocios de tu radar, tus oportunidades y la cartera de clientes. ¿En qué te ayudo?`);
  $("#chatChips").innerHTML = ["¿Cuáles son los 5 mejores para visitar hoy?", "¿Qué clínicas tengo cerca?", "Resume mi embudo de ventas", "¿Qué ofrezco a un gimnasio de 20 empleados?"].map((t) => `<button>${t}</button>`).join("");
}
$("#chatChips").onclick = (e) => { if (e.target.tagName === "BUTTON") { $("#chatIn").value = e.target.textContent; $("#chatForm").requestSubmit(); } };
$("#chatBtn").onclick = () => $("#chat").classList.toggle("hidden");
$("#chatClose").onclick = () => $("#chat").classList.add("hidden");
$("#chatForm").onsubmit = async (e) => {
  e.preventDefault();
  const t = $("#chatIn").value.trim(); if (!t) return; $("#chatIn").value = "";
  msg("yo", t); const d = msg("ia", "…");
  try {
    const r = await api("/chat", {
      mensajes: S.chat.slice(0, -1).filter((m, i) => i > 0),
      contexto: { comercial: comercialNombre(), negocios: S.negocios.map((n) => ({ nombre: n.nombre, tipo: n.tipo, sector: n.sector, score: n.score.total, nivel: n.score.nivel, competencia: !!n.competencia, distancia: n.distancia })), leads: S.leads, noticias: [...(S.nz?.noticias || []), ...(S.nz?.demo || [])].slice(0, 15).map((n) => ({ titulo: n.titulo, medio: n.medio, relevancia: n.relevancia, oportunidad: n.oportunidad, demo: !!n.demo })) },
    });
    d.innerHTML = md(r.texto); S.chat[S.chat.length - 1].texto = r.texto;
  } catch (er) { d.textContent = "No he podido responder: " + er.message; S.chat.pop(); }
};

init();
