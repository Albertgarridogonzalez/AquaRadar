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
map.on("click", () => cerrarFicha());

// ── Vistas ────────────────────────────────────────────────────────
let mapZ, mapR;
function vista(v) {
  if ($("#ficha")?.classList.contains("on")) cerrarFichaUI();
  if (v !== "zonas" && modoZona) setModo(null);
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
  pintarFiltros(); chatBienvenida();
  localizar(true); // la ubicación y la búsqueda arrancan ya, en paralelo con los datos
  try {
    S.init = await api("/init");
    $("#comercial").innerHTML = S.init.comerciales.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
    $("#comercial").value = S.comercial;
    await cargarComercial({ zonas: S.init.zonas, leads: S.init.leads });
    pintarFiltros();
  } catch (e) { toast("No se pudo conectar con el servidor: " + e.message, 6000); }
}
async function cargarComercial(pre) {
  [S.zonas, S.leads] = pre?.zonas ? [pre.zonas, pre.leads] : await Promise.all([api("/zonas"), api("/leads")]);
  S.zonas.forEach((z) => (z.anillo = JSON.parse(z.anillo || "[]")));
  $("#zonaSel").innerHTML = `<option value="">Buscar en mi zona…</option>` + S.zonas.map((z) => `<option value="${z.id}">${esc(z.nombre)}</option>`).join("");
  capaZonas.clearLayers();
  S.zonas.forEach((z) => L.polygon(z.anillo.map(([lo, la]) => [la, lo]), { color: z.color, weight: 2, fillOpacity: 0.05, dashArray: "6 4", interactive: false }).addTo(capaZonas));
}
$("#comercial").onchange = async (e) => { S.comercial = localStorage.comercial = e.target.value; loading("Cargando tu zona…"); await cargarComercial().catch((er) => toast(er.message)); loading(false); toast(`Hola, ${comercialNombre()}`); };

// ── Radar ─────────────────────────────────────────────────────────
function localizar(auto) {
  if (!navigator.geolocation) return buscarEn(map.getCenter().lat, map.getCenter().lng);
  $("#stats").textContent = "Detectando tu ubicación…";
  navigator.geolocation.getCurrentPosition(
    (p) => { S.me = [p.coords.latitude, p.coords.longitude]; buscarEn(...S.me, true); },
    () => { loading(false); if (auto) toast("Sin permiso de ubicación: busco en el centro del mapa"); buscarEn(map.getCenter().lat, map.getCenter().lng); },
    { enableHighAccuracy: false, timeout: 7000, maximumAge: 300000 });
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
// ── Marcadores sin solaparse, según el zoom (como en un portal inmobiliario) ──
//  · zoom 17 o más: todos, y los que se pisan se separan un poco con una línea a su sitio real
//  · zoom 15-16: si dos se pisan queda el de más puntuación
//  · zoom 14 o menos: bolas grises con el número de empresas de cada zona
const PRIO = { verde: 3, cliente: 2, amarillo: 1, rojo: 0 };
const OFFS = [[0, 0], [0, -27], [0, 27], [39, 0], [-39, 0], [39, -27], [-39, -27], [39, 27], [-39, 27], [0, -54], [0, 54], [78, 0], [-78, 0]];
function pinMarker(n, ll) {
  const nv = n.score.nivel, txt = nv === "cliente" ? "★" : n.score.total;
  return L.marker(ll, { icon: L.divIcon({ html: `<div class="pin p-${nv}">${txt}</div>`, className: "pinw", iconSize: [34, 24], iconAnchor: [17, 12] }), zIndexOffset: PRIO[nv] * 100 + n.score.total, riseOnHover: true })
    .bindTooltip(`${esc(n.nombre)} · ${n.score.total}`).on("click", () => abrirFicha(n));
}
function pintarPins() {
  capa.clearLayers();
  const vs = S.vis || [], z = map.getZoom();
  if (!vs.length) return;
  if (z <= 14) {
    // Bolas grises por zonas: agrupa las empresas a menos de 80 px de cada grupo (sin bolas solapadas)
    const grupos = [];
    vs.forEach((n) => {
      const p = map.project([n.lat, n.lon], z);
      const g = grupos.find((q) => Math.hypot(q.x - p.x, q.y - p.y) < 80);
      if (g) { g.m.push(n); g.x += (p.x - g.x) / g.m.length; g.y += (p.y - g.y) / g.m.length; } else grupos.push({ x: p.x, y: p.y, m: [n] });
    });
    grupos.map((q) => q.m).forEach((g) => {
      if (g.length === 1) return pinMarker(g[0], [g[0].lat, g[0].lon]).addTo(capa);
      const lat = g.reduce((a, n) => a + n.lat, 0) / g.length, lon = g.reduce((a, n) => a + n.lon, 0) / g.length;
      const verdes = g.filter((n) => n.score.nivel === "verde").length, d = g.length > 50 ? 54 : g.length > 15 ? 46 : 38;
      L.marker([lat, lon], { icon: L.divIcon({ html: `<div class="clu" style="width:${d}px;height:${d}px"><b>${g.length}</b>${verdes ? `<i>${verdes}</i>` : ""}</div>`, className: "pinw", iconSize: [d, d], iconAnchor: [d / 2, d / 2] }), zIndexOffset: 500 })
        .bindTooltip(`${g.length} empresas · ${verdes} muy interesantes`)
        .on("click", () => map.flyToBounds(L.latLngBounds(g.map((n) => [n.lat, n.lon])).pad(0.3), { maxZoom: 17, duration: 0.6 })).addTo(capa);
    });
    return;
  }
  const W = 38, H = 26, puestos = [], separar = z >= 17;
  const orden = [...vs].sort((a, b) => PRIO[b.score.nivel] - PRIO[a.score.nivel] || b.score.total - a.score.total);
  const choca = (x, y) => puestos.some((q) => Math.abs(q.x - x) < W && Math.abs(q.y - y) < H);
  orden.forEach((n) => {
    const p = map.project([n.lat, n.lon], z);
    const off = (separar ? OFFS : OFFS.slice(0, 1)).find(([dx, dy]) => !choca(p.x + dx, p.y + dy));
    if (!off) return; // no cabe: se oculta (queda el de más puntuación)
    const x = p.x + off[0], y = p.y + off[1]; puestos.push({ x, y });
    const ll = map.unproject([x, y], z);
    if (off[0] || off[1]) {
      L.polyline([[n.lat, n.lon], ll], { color: "#0f1b2a", weight: 1.2, opacity: 0.45, interactive: false }).addTo(capa);
      L.circleMarker([n.lat, n.lon], { radius: 3, color: "#fff", weight: 1.5, fillColor: COL[n.score.nivel], fillOpacity: 1, interactive: false }).addTo(capa);
    }
    pinMarker(n, ll).addTo(capa);
  });
}
map.on("zoomend", pintarPins);
function pintarNegocios() {
  const vs = visibles();
  S.vis = vs; pintarPins();
  const c = (k) => S.negocios.filter((n) => n.score.nivel === k).length;
  $("#stats").innerHTML = `<b>${S.negocios.length}</b> negocios · <span style="color:${COL.verde}">● ${c("verde")}</span> <span style="color:${COL.amarillo}">● ${c("amarillo")}</span> <span style="color:${COL.rojo}">● ${c("rojo")}</span> <span style="color:${COL.cliente}">● ${c("cliente")} clientes</span>`;
  $("#list").innerHTML = vs.map((n, i) => `<div class="li" data-i="${S.negocios.indexOf(n)}"><div class="sc" style="background:${COL[n.score.nivel]}">${n.score.total}</div><div><b>${esc(n.nombre)}</b><small>${esc(n.tipo)} · ${n.distancia != null ? n.distancia + " m" : ""}${n.competencia ? " · ⚠️ competencia" : ""}</small></div></div>`).join("") || `<p class="muted" style="padding:14px">Sin resultados con estos filtros.</p>`;
}
$("#list").onclick = (e) => { const li = e.target.closest(".li"); if (!li) return; const n = S.negocios[+li.dataset.i]; if (matchMedia("(max-width:700px)").matches) $("#list").classList.remove("on"); abrirFicha(n); };
$("#listToggle").onclick = () => $("#list").classList.toggle("on");
$("#stats").onclick = () => { if (S.negocios?.length && matchMedia("(max-width:700px)").matches) $("#list").classList.toggle("on"); };
$("#map").addEventListener("click", () => { if (matchMedia("(max-width:700px)").matches) $("#list").classList.remove("on"); });

// ── Ficha ─────────────────────────────────────────────────────────
// Negocio seleccionado: el mapa vuela hasta él (se aleja y se acerca) y el punto se resalta con un anillo que late
let selMarker = null;
function marcarSel(n) {
  if (n.lat == null || n.lon == null) return;
  selMarker?.remove();
  selMarker = L.marker([n.lat, n.lon], { icon: L.divIcon({ html: `<div class="selm" style="--c:${COL[n.score?.nivel] || COL.verde}"></div>`, className: "", iconSize: [26, 26] }), zIndexOffset: 2000, interactive: false })
    .bindTooltip(esc(n.nombre), { permanent: true, direction: "top", offset: [0, -16], className: "seltip" }).addTo(map);
  // Se centra en la parte del mapa que deja libre la ficha (a la izquierda en ordenador, arriba en el móvil)
  const z = Math.max(map.getZoom(), 18), movil = matchMedia("(max-width:700px)").matches, sz = map.getSize();
  const off = movil ? L.point(0, 0) : L.point(Math.min(220, sz.x / 4), 0);
  const centro = map.unproject(map.project([n.lat, n.lon], z).add(off), z);
  map.flyTo(centro, z, { duration: 0.9 });
}
// En el móvil la ficha es un modal: el botón «atrás» del teléfono también la cierra
window.addEventListener("popstate", () => { if ($("#ficha").classList.contains("on")) cerrarFicha(); });
function cerrarFichaUI() { if (history.state?.ficha) history.back(); else cerrarFicha(); }
function cerrarFicha() { $("#ficha").classList.remove("on"); $("#v-radar").classList.remove("conficha"); document.body.classList.remove("conficha"); selMarker?.remove(); selMarker = null; }
async function abrirFicha(n) {
  const p = $("#ficha");
  if (esMovil() && !history.state?.ficha) history.pushState({ ficha: 1 }, "");
  marcarSel(n); $("#v-radar").classList.add("conficha"); document.body.classList.add("conficha");
  S.ficha = { ...n, cargando: true };
  p.innerHTML = cabecera(n) + `<div class="pb"><div class="skel"></div><div class="skel" style="width:70%"></div><div class="skel"></div><p class="muted">Consultando Google y el Catastro…</p></div>`;
  p.classList.add("on"); p.scrollTop = 0;
  try {
    const f = await api(`/ficha?id=${encodeURIComponent(n.id)}`);
    f.distancia = n.distancia; S.ficha = f;
    const i = S.negocios.findIndex((x) => x.id === f.id); if (i >= 0) { S.negocios[i].score = f.score; pintarNegocios(); }
    if (!f.ia) f.iaCargando = true;
    pintarFicha("resumen");
    if (!f.ia) api(`/fichaIA?id=${encodeURIComponent(f.id)}`).then((ia) => { f.ia = ia; }).catch(() => {}).finally(() => {
      f.iaCargando = false;
      if (S.ficha === f && $("#ficha").classList.contains("on") && $(".ptabs button.on")?.dataset.t === "resumen") { const y = p.scrollTop; pintarFicha("resumen"); p.scrollTop = y; }
    });
  } catch (e) { p.querySelector(".pb").innerHTML = `<div class="box">No se pudo cargar la ficha: ${esc(e.message)}</div>`; }
}
function cabecera(f, tab) {
  return `<div class="ph"><button class="x sm" onclick="cerrarFichaUI()" aria-label="Cerrar y volver al mapa">✕</button>
  <div class="hero"><div class="ring" style="--p:${f.score.total};--c:${COL[f.score.nivel]}"><b>${f.score.total}</b></div>
  <div class="heroTxt"><span class="tag" style="--c:${COL[f.score.nivel]}">${NIVEL[f.score.nivel]}</span>
  <h2>${esc(f.nombre)}</h2><div class="muted">${esc(f.tipo)}${f.distancia != null ? " · a " + f.distancia + " m" : ""}</div></div></div>
  ${tab ? `<div class="ptabs">${[["resumen", "Resumen"], ["noticias", "📰 Noticias"], ["contactar", "✉️ Contactar"], ["crm", "📋 Seguimiento"]].map(([k, v]) => `<button data-t="${k}" class="${tab === k ? "on" : ""}">${v}</button>`).join("")}</div>` : ""}</div>`;
}
function pintarFicha(tab) {
  const f = S.ficha, p = $("#ficha");
  const lead = S.leads.find((l) => l.placeId === f.id);
  let body = "";
  if (tab === "resumen") {
    const c = f.catastro;
    body = `
    ${f.iaCargando ? `<div class="box ai"><b>💡 Preparando el argumento de visita…</b><div class="skel"></div><div class="skel" style="width:65%"></div></div>` : ""}${f.ia?.argumento ? `<div class="box ai"><b>💡 Por qué visitarle</b><br>${esc(f.ia.argumento)}${f.ia.preguntas?.length ? `<br><br><b>Preguntas para la visita</b><ul style="margin:4px 0 0;padding-left:18px">${f.ia.preguntas.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}</div>` : ""}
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
    if (modoZona !== "dibujo") { e.layer.remove(); return; }
    const ring = e.layer.getLatLngs()[0].map((p) => [+p.lng.toFixed(6), +p.lat.toFixed(6)]);
    e.layer.remove();
    setModo(null);
    const nombre = prompt("Nombre de la zona:", `Zona ${S.zonas.length + 1}`); if (!nombre) return;
    await guardarZona({ nombre, tipo: "dibujo", anillo: ring });
  });
  mapZ.on("click", async (e) => {
    if (modoZona !== "barrios" || consultando) return;
    consultando = true; $("#mapZ").classList.add("cargando");
    try {
      const sel = await areaEn(e.latlng.lat, e.latlng.lng, mapZ.getZoom());
      if (modoZona !== "barrios") return;
      if (!sel) return toast("No se pudo delimitar esta zona; prueba a dibujarla.");
      const i = barriosSel.findIndex((b) => b.id === sel.id);
      if (i >= 0) barriosSel.splice(i, 1); else barriosSel.push(sel);
      capaSel.clearLayers();
      barriosSel.forEach((b) => L.polygon(b.ring.map(([lo, la]) => [la, lo]), { color: "#f97316", weight: 2, fillOpacity: 0.25, dashArray: b.aprox ? "6 4" : null }).bindTooltip(b.nombre, { permanent: true, direction: "center" }).addTo(capaSel));
      contarSel();
    } catch { toast("No se pudo consultar la zona"); } finally { consultando = false; $("#mapZ").classList.remove("cargando"); }
  });
  mapZ.on("zoomend", () => { if (modoZona === "barrios") { setModo("barrios"); contarSel(); } });
  mapZ.on("pm:drawend", () => { if (modoZona === "dibujo") setModo(null); });
  // Escape cancela el modo activo
  document.addEventListener("keydown", (k) => { if (k.key === "Escape" && modoZona) setModo(null); });
}
// Nivel según el zoom: barrio (≥15), distrito (13-14) o municipio (≤12)
const nivelDeZoom = (z) => (z >= 15 ? "barrio" : z >= 13 ? "distrito" : "municipio");
function nivelHint() { const n = nivelDeZoom(mapZ.getZoom()); const e = $("#nivelZona"); if (e) e.textContent = { barrio: "barrios", distrito: "distritos", municipio: "pueblos o ciudades enteras" }[n]; }
async function nominatim(lat, lon, zoom) {
  return fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&zoom=${zoom}&polygon_geojson=1&polygon_threshold=0.0002&accept-language=es`).then((r) => r.json());
}
function anillo(g) { return g.type === "Polygon" ? g.coordinates[0] : g.coordinates.sort((a, b) => b[0].length - a[0].length)[0][0]; }
const SUB = ["neighbourhood", "quarter", "suburb", "city_district", "borough", "district"];
async function areaEn(lat, lon, z) {
  const nivel = nivelDeZoom(z);
  if (nivel !== "municipio") {
    const r = await nominatim(lat, lon, nivel === "barrio" ? 14 : 12);
    if (r.geojson && /Polygon/.test(r.geojson.type) && SUB.includes(r.addresstype)) return { id: r.place_id, nombre: r.name, ring: anillo(r.geojson) };
    if (nivel === "barrio") {
      // OpenStreetMap no tiene el contorno de este barrio: se crea uno aproximado de ~400 m con su nombre real
      const a = (await nominatim(lat, lon, 17)).address || {};
      const nombre = a.neighbourhood || a.quarter || a.suburb || a.locality || a.road || "Barrio";
      const R = 400, ring = [];
      for (let k = 0; k <= 6; k++) { const t = (Math.PI / 3) * k + Math.PI / 6; ring.push([lon + (R * Math.cos(t)) / (111320 * Math.cos(lat * Math.PI / 180)), lat + (R * Math.sin(t)) / 111320]); }
      return { id: `aprox-${lat.toFixed(4)},${lon.toFixed(4)}`, nombre: `${nombre} (aprox.)`, ring, aprox: true };
    }
  }
  const m = await nominatim(lat, lon, 10);
  if (m.geojson && /Polygon/.test(m.geojson.type)) return { id: m.place_id, nombre: m.name, ring: anillo(m.geojson) };
  return null;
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
// ── Modo de edición de zonas: solo uno a la vez (dibujar o elegir barrios) ──
var modoZona = null, consultando = false;
function setModo(m) {
  modoZona = m;
  barrioModo = m === "barrios";
  if (m !== "dibujo") try { mapZ.pm.disableDraw(); } catch {}
  if (m !== "barrios") { barriosSel = []; capaSel?.clearLayers(); }
  $("#btnDibujar").disabled = !!m; $("#btnBarrios").disabled = !!m;
  $("#btnDibujar").classList.toggle("activo", m === "dibujo"); $("#btnBarrios").classList.toggle("activo", m === "barrios");
  $("#zonasList").classList.toggle("bloq", !!m);
  const c = $("#mapZ"); c.classList.toggle("modo-dibujo", m === "dibujo"); c.classList.toggle("modo-barrios", m === "barrios");
  const h = $("#barrioHint");
  if (!m) return h.classList.add("hidden");
  h.classList.remove("hidden");
  $("#modoTxt").innerHTML = m === "dibujo"
    ? "<b>✏️ Dibujando zona.</b> Toca el mapa para marcar los vértices y pulsa «Terminar» (o toca el primer punto) para cerrarla."
    : `<b>🏘️ Eligiendo ${({ barrio: "barrios", distrito: "distritos", municipio: "pueblos o ciudades enteras" })[nivelDeZoom(mapZ.getZoom())]}.</b> Toca el mapa para añadir o quitar. Acerca el zoom para barrios y aléjalo para pueblos enteros. <span id="selN"></span>`;
  $("#btnGuardarBarrios").textContent = m === "dibujo" ? "Terminar" : "Guardar selección";
}
function contarSel() { const e = $("#selN"); if (e) e.textContent = barriosSel.length ? `(${barriosSel.length} elegidos)` : ""; }
function barrioFin() { setModo(null); }
$("#btnDibujar").onclick = () => {
  if (modoZona) return;
  setModo("dibujo");
  mapZ.pm.enableDraw("Polygon", { snappable: true, finishOn: "dblclick" });
};
$("#btnBarrios").onclick = () => { if (modoZona) return; setModo("barrios"); };
$("#btnCancelarBarrios").onclick = () => setModo(null);
$("#btnGuardarBarrios").onclick = async () => {
  if (modoZona === "dibujo") {
    const d = mapZ.pm.Draw.Polygon;
    if (!d._layer || d._layer.getLatLngs().length < 3) return toast("Marca al menos 3 puntos");
    return d._finishShape();
  }
  if (!barriosSel.length) return toast("Toca algún barrio primero");
  // Se une la selección en un único contorno (envolvente convexa) para buscar dentro
  const hull = convexHull(barriosSel.flatMap((b) => b.ring));
  const nombre = prompt("Nombre de la zona:", barriosSel.map((b) => b.nombre).join(" + ").slice(0, 60)); if (!nombre) return;
  await guardarZona({ nombre, tipo: "barrio", anillo: hull.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]) });
  setModo(null);
};
function convexHull(p) {
  p = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const x of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], x) <= 0) lo.pop(); lo.push(x); }
  for (const x of p.reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], x) <= 0) up.pop(); up.push(x); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// ── CRM: tablero con arrastrar y soltar (ratón y dedo) ────────────
const EST_ICO = { visitar: "📍", visitado: "👋", interesado: "🔥", presupuesto: "📄", ganado: "🏆", perdido: "✖️" };
const SECT_ICO = { oficina: "🏢", salud: "🩺", deporte: "🏋️", educacion: "🎓", industria: "🏭", atencion: "🛎️", comercio: "🛍️", horeca: "☕", otros: "📌" };
const esMovil = () => matchMedia("(max-width:700px)").matches;
let crmCol = "visitar", sortables = [];
function fechaTxt(f) {
  if (!f) return "";
  const d = Math.round((new Date(f) - new Date(new Date().toISOString().slice(0, 10))) / 864e5);
  const t = d === 0 ? "Hoy" : d === 1 ? "Mañana" : d === -1 ? "Ayer" : d < 0 ? `Hace ${-d} días` : `En ${d} días`;
  return `<span class="fecha ${d < 0 ? "tarde" : d === 0 ? "hoy" : ""}">📅 ${t}</span>`;
}
function tarjetaLead(l) {
  return `<div class="lead" data-id="${esc(l.id)}">
    <div class="lt"><span class="si">${SECT_ICO[l.sector] || "📌"}</span><b>${esc(l.nombre)}</b>${l.score ? `<span class="sb">${l.score}</span>` : ""}</div>
    <div class="lm">${l.potencialMes ? `<span class="eur">${eur(l.potencialMes)}/mes</span>` : ""}${fechaTxt(l.proximaAccion)}</div>
    ${l.nota ? `<div class="ln">${esc(l.nota.slice(0, 80))}</div>` : ""}
  </div>`;
}
function pintarCRM() {
  document.body.classList.remove("arrastrando");
  const total = S.leads.filter((l) => l.estado !== "perdido").reduce((a, l) => a + (l.potencialMes || 0), 0);
  $("#crmResumen").textContent = `${S.leads.length} oportunidades · ${eur(total)}/mes en juego`;
  // Pestañas de estado (en el móvil también son zonas donde soltar una tarjeta)
  $("#crmTabs").innerHTML = ESTADOS.map(([k, v]) => {
    const n = S.leads.filter((l) => l.estado === k).length;
    return `<button class="ct ${k === crmCol ? "on" : ""}" data-col="${k}"><span>${EST_ICO[k]} ${v}</span><b>${n}</b><div class="drop" data-estado="${k}"></div></button>`;
  }).join("");
  $("#kanban").innerHTML = ESTADOS.map(([k, v]) => {
    const ls = S.leads.filter((l) => l.estado === k).sort((a, b) => (a.proximaAccion || "9").localeCompare(b.proximaAccion || "9"));
    const suma = ls.reduce((a, l) => a + (l.potencialMes || 0), 0);
    return `<div class="col" id="col-${k}" data-col="${k}"><h3><span>${EST_ICO[k]} ${v}</span><span class="muted">${ls.length}${suma ? " · " + eur(suma) : ""}</span></h3>
      <div class="cards" data-estado="${k}">${ls.map(tarjetaLead).join("")}</div>
      ${ls.length ? "" : `<div class="vacio">Arrastra aquí una oportunidad</div>`}</div>`;
  }).join("");
  sortables.forEach((s) => s.destroy()); sortables = [];
  const opts = {
    group: "crm", animation: 180, delay: 160, delayOnTouchOnly: true, ghostClass: "ghost", chosenClass: "chosen", dragClass: "dragging",
    forceFallback: true, fallbackOnBody: true, scroll: true, scrollSensitivity: 80, bubbleScroll: true,
    onStart: () => document.body.classList.add("arrastrando"),
    onEnd: () => document.body.classList.remove("arrastrando"),
    onAdd: (ev) => moverLead(ev.item.dataset.id, ev.to.dataset.estado),
  };
  document.querySelectorAll("#kanban .cards").forEach((el) => sortables.push(new Sortable(el, opts)));
  document.querySelectorAll("#crmTabs .drop").forEach((el) => sortables.push(new Sortable(el, { group: { name: "crm", pull: false, put: true }, onAdd: (ev) => { ev.item.remove(); moverLead(ev.item.dataset.id, el.dataset.estado); } })));
  if (esMovil()) irCol(crmCol, false);
}
async function moverLead(id, estado) {
  const l = S.leads.find((x) => x.id === id); if (!l || !estado || l.estado === estado) return pintarCRM();
  const antes = l.estado; l.estado = estado;
  if (navigator.vibrate) navigator.vibrate(15);
  toast(`${EST_ICO[estado]} ${l.nombre} → ${ESTADOS.find((e) => e[0] === estado)[1]}`);
  pintarCRM();
  try { await api("/leads", l); } catch (er) { l.estado = antes; pintarCRM(); toast("No se pudo guardar: " + er.message); }
}
function irCol(k, suave = true) {
  crmCol = k;
  document.querySelectorAll("#crmTabs .ct").forEach((b) => b.classList.toggle("on", b.dataset.col === k));
  const c = $(`#col-${k}`); if (c) $("#kanban").scrollTo({ left: c.offsetLeft - 12, behavior: suave ? "smooth" : "auto" });
  $(`#crmTabs [data-col="${k}"]`)?.scrollIntoView({ inline: "center", block: "nearest", behavior: suave ? "smooth" : "auto" });
}
$("#crmTabs").onclick = (e) => { const b = e.target.closest(".ct"); if (b) irCol(b.dataset.col); };
let scrollT;
$("#kanban").addEventListener("scroll", () => {
  if (!esMovil()) return;
  clearTimeout(scrollT);
  scrollT = setTimeout(() => {
    const x = $("#kanban").scrollLeft + 40;
    const col = [...document.querySelectorAll("#kanban .col")].reduce((a, c) => (c.offsetLeft <= x ? c : a), null);
    if (col && col.dataset.col !== crmCol) { crmCol = col.dataset.col; document.querySelectorAll("#crmTabs .ct").forEach((b) => b.classList.toggle("on", b.dataset.col === crmCol)); $(`#crmTabs [data-col="${crmCol}"]`)?.scrollIntoView({ inline: "center", block: "nearest" }); }
  }, 80);
});
// Hoja de detalle de una oportunidad
$("#kanban").onclick = (e) => { const c = e.target.closest(".lead"); if (c) abrirLead(c.dataset.id); };
function abrirLead(id) {
  const l = S.leads.find((x) => x.id === id); if (!l) return;
  const i = ESTADOS.findIndex((e) => e[0] === l.estado);
  $("#leadSheet").innerHTML = `<div class="handle"></div>
    <div class="lsh"><span class="si big">${SECT_ICO[l.sector] || "📌"}</span><div><h2>${esc(l.nombre)}</h2><div class="muted">${esc(S.init?.sectores[l.sector]?.label || "")}${l.direccion ? " · " + esc(l.direccion) : ""}</div></div><button class="x sm" id="lsClose">✕</button></div>
    <div class="estados">${ESTADOS.map(([k, v], j) => `<button data-e="${k}" class="${k === l.estado ? "on" : ""} ${j < i ? "past" : ""}">${EST_ICO[k]}<span>${v}</span></button>`).join("")}</div>
    <div class="kv"><span>Potencial</span><b>${l.potencialMes ? eur(l.potencialMes) + "/mes" : "—"}</b></div>
    <div class="kv"><span>Próxima acción</span><input type="date" id="lsFecha" value="${esc(l.proximaAccion || "")}"></div>
    <textarea id="lsNota" placeholder="Notas de la visita…" style="min-height:90px;margin-top:8px">${esc(l.nota || "")}</textarea>
    <div class="row2">
      ${l.telefono ? `<a class="btn" href="tel:${esc(l.telefono)}">📞 Llamar</a>` : ""}
      ${l.lat ? `<a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lon}">🧭 Ir</a>` : ""}
      ${l.placeId ? `<button id="lsFicha">📄 Ficha</button>` : ""}
      <button class="pri" id="lsGuardar">💾 Guardar</button>
    </div>`;
  $("#leadSheet").classList.add("on"); $("#sheetBg").classList.add("on");
  $("#leadSheet").querySelectorAll("[data-e]").forEach((b) => (b.onclick = () => { $("#leadSheet").querySelectorAll("[data-e]").forEach((x) => x.classList.toggle("on", x === b)); l._nuevo = b.dataset.e; }));
  $("#lsClose").onclick = cerrarLead;
  $("#lsGuardar").onclick = async () => {
    const est = l._nuevo || l.estado; delete l._nuevo;
    l.proximaAccion = $("#lsFecha").value; l.nota = $("#lsNota").value;
    cerrarLead();
    if (est !== l.estado) await moverLead(l.id, est); else { await api("/leads", l).catch((er) => toast(er.message)); pintarCRM(); toast("Guardado"); }
  };
  if ($("#lsFicha")) $("#lsFicha").onclick = () => { cerrarLead(); vista("radar"); abrirFicha({ id: l.placeId, lat: l.lat, lon: l.lon, nombre: l.nombre, tipo: l.tipo, score: { nivel: "verde", total: l.score || 0, partes: [] } }); };
}
function cerrarLead() { $("#leadSheet").classList.remove("on"); $("#sheetBg").classList.remove("on"); }
$("#sheetBg").onclick = cerrarLead;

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
