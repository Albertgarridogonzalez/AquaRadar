"use strict";
const { onRequest } = require("firebase-functions/v2/https");
const { setGlobalOptions, logger } = require("firebase-functions/v2");
const admin = require("firebase-admin");
const { GoogleAuth } = require("google-auth-library");
const { GoogleGenAI } = require("@google/genai");
const seed = require("./seed");

setGlobalOptions({ region: "europe-southwest1", maxInstances: 5 });
admin.initializeApp();
const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });
const PROJECT = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "aquaradar-zaorit";

// ── Límites de gasto ──────────────────────────────────────────────
// Topes diarios para quedarse dentro del cupo gratis mensual de Google Places (~5.000 búsquedas Pro y ~1.000 fichas Enterprise)
const PLACES_DAILY_MAX = { places: 150, fichas: 30 };
const AI_DAILY_MAX = 600;         // llamadas a Gemini al día como máximo
const CACHE_DAYS = 7;

// Modelos de Gemini más baratos, en orden de preferencia. Se usa el primero que responda.
const MODELS = (process.env.GEMINI_MODELS || "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3-flash-lite,gemini-3.8-flash").split(",");
let modelOk = null;
const ai = new GoogleGenAI({ vertexai: true, project: PROJECT, location: "global" });
const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });

// ── Utilidades ────────────────────────────────────────────────────
const today = () => new Date().toISOString().slice(0, 10);
const fresh = (ts, days = CACHE_DAYS) => ts && Date.now() - new Date(ts).getTime() < days * 864e5;
const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(36); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function haversine(a, b, c, d) {
  const R = 6371000, p1 = a * Math.PI / 180, p2 = c * Math.PI / 180;
  const x = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((d - b) * Math.PI / 360) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function inPolygon(lat, lon, ring) { // ring: [[lon,lat],...]
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
async function counter(name, max) {
  const ref = db.doc(`uso/${name}-${today()}`);
  const n = await db.runTransaction(async (t) => {
    const s = await t.get(ref); const v = (s.exists ? s.data().n : 0) + 1;
    t.set(ref, { n: v, dia: today() }); return v;
  });
  if (n > max) throw Object.assign(new Error(`Se ha alcanzado el límite diario de ${name} de la demo (${max}). Vuelve a probar mañana.`), { status: 429 });
}

// ── Seed ──────────────────────────────────────────────────────────
let seedOk = false, comercialesCache = null;
async function ensureSeed() {
  if (seedOk) return;
  const meta = await db.doc("meta/seed").get();
  if (meta.exists && meta.data().version === 2) { seedOk = true; return; }
  const batch = db.batch();
  seed.COMERCIALES.forEach((c) => batch.set(db.doc(`comerciales/${c.id}`), c));
  seed.clientes().forEach((c) => batch.set(db.doc(`clientes/${c.id}`), c));
  seed.leads().forEach((l) => batch.set(db.doc(`leads/${l.id}`), l));
  batch.set(db.doc("meta/seed"), { version: 2, fecha: new Date().toISOString() });
  await batch.commit();
  seedOk = true;
}
let clientesCache = null;
async function getClientes() {
  if (!clientesCache) clientesCache = (await db.collection("clientes").get()).docs.map((d) => d.data());
  return clientesCache;
}

// ── Gemini (Vertex AI) ────────────────────────────────────────────
async function gemini(prompt, { search = false, json = false, system } = {}) {
  await counter("ia", AI_DAILY_MAX);
  const config = { temperature: 0.4, maxOutputTokens: 1400 };
  if (system) config.systemInstruction = system;
  if (search) config.tools = [{ googleSearch: {} }];
  else if (json) config.responseMimeType = "application/json";
  const list = modelOk ? [modelOk, ...MODELS.filter((m) => m !== modelOk)] : MODELS;
  let last;
  for (const model of list) {
    try {
      const r = await ai.models.generateContent({ model, contents: prompt, config });
      modelOk = model;
      const fuentes = (r.candidates?.[0]?.groundingMetadata?.groundingChunks || [])
        .map((c) => c.web).filter(Boolean).map((w) => ({ titulo: w.title, url: w.uri }));
      return { text: r.text || "", fuentes, model };
    } catch (e) { last = e; logger.warn(`Modelo ${model} falló: ${e.message}`); }
  }
  throw last;
}
function parseJson(text) {
  const m = String(text).match(/```(?:json)?\s*([\s\S]*?)```/) || [null, text];
  const s = m[1].trim(); const a = s.indexOf("{"), b = s.lastIndexOf("}");
  try { return JSON.parse(a >= 0 ? s.slice(a, b + 1) : s); } catch { return null; }
}

// ── Google Places (API nueva, autenticada con la cuenta de servicio, sin clave) ──
async function places(path, body, fieldMask, method = "POST", tipo = "places") {
  await counter(tipo, PLACES_DAILY_MAX[tipo]);
  const client = await auth.getClient();
  const { token } = await client.getAccessToken();
  const r = await fetch(`https://places.googleapis.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "X-Goog-User-Project": PROJECT, "X-Goog-FieldMask": fieldMask, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Places ${r.status}: ${j.error?.message || JSON.stringify(j).slice(0, 200)}`);
  return j;
}
const LIST_MASK = "places.id,places.displayName,places.formattedAddress,places.location,places.types,places.primaryType,places.primaryTypeDisplayName,places.businessStatus,places.googleMapsUri,nextPageToken";
// Búsquedas por texto que cubren los sectores que interesan a una empresa de agua y café para empresas
const QUERIES = ["oficinas empresas", "asesoría gestoría abogados", "clínica centro médico dental", "gimnasio centro deportivo", "academia colegio escuela", "taller almacén nave industrial", "hotel residencia", "tienda comercio"];

const TYPE_SECTOR = [
  [/accounting|lawyer|insurance|real_estate|corporate|consult|finance|bank|travel_agency|employment|coworking|government|city_hall|local_government|embassy|courthouse|post_office/, "oficina"],
  [/dentist|doctor|hospital|physiotherap|medical|clinic|pharmacy|veterinar|health|chiropractor|optician|wellness|massage|spa/, "salud"],
  [/gym|fitness|sports|stadium|yoga|swimming|golf|athletic/, "deporte"],
  [/school|university|college|academy|preschool|library|driving_school|education/, "educacion"],
  [/car_repair|car_wash|manufacturer|warehouse|storage|wholesaler|factory|moving|courier|logistic|electrician|plumber|roofing|contractor|car_dealer|auto_parts|industrial/, "industria"],
  [/hotel|lodging|hostel|motel|guest_house|nursing|retirement|community_center|church|funeral|beauty_salon|hair|barber/, "atencion"],
  [/restaurant|cafe|bar|bakery|meal|food|night_club|ice_cream|coffee/, "horeca"],
  [/store|shop|supermarket|market|mall|florist/, "comercio"],
];
const SECTOR_BASE = { oficina: 40, salud: 38, deporte: 38, educacion: 36, industria: 34, atencion: 30, comercio: 16, horeca: 6, otros: 18 };
const AFLUENCIA = { salud: 18, deporte: 20, educacion: 18, atencion: 16, oficina: 10, industria: 6, comercio: 8, horeca: 4, otros: 6 };
const EMPLEADOS_TIPICOS = { oficina: 14, salud: 9, deporte: 6, educacion: 16, industria: 12, atencion: 12, comercio: 4, horeca: 6, otros: 5 };

function sectorDe(types = [], primary = "") {
  const k = [primary, ...types].join(" ");
  for (const [re, s] of TYPE_SECTOR) if (re.test(k)) return s;
  return "otros";
}
// Señales simuladas de la base de datos de prueba: si ya es cliente o tiene competencia (deterministas por negocio)
function señalesDemo(id) {
  const h = parseInt(hash(id), 36);
  return { cliente: h % 29 === 0, competencia: h % 5 === 1 ? seed.COMPETIDORES[h % 3] : null };
}

function puntuar(p, extra = {}) {
  const s = p.sector;
  const empleados = extra.empleados ?? EMPLEADOS_TIPICOS[s];
  const tam = clamp(Math.round(Math.log2(1 + empleados) * 6), 2, 30);
  const partes = [
    { clave: "Sector", puntos: SECTOR_BASE[s], max: 40, motivo: seed.SECTORES[s].label },
    { clave: "Tamaño", puntos: tam, max: 30, motivo: `${empleados} empleados ${extra.empleados != null ? "(estimado con el Catastro)" : "(típico del sector)"}` },
    { clave: "Afluencia", puntos: AFLUENCIA[s], max: 20, motivo: AFLUENCIA[s] >= 16 ? "Mucho público o clientes esperando" : "Poco público" },
  ];
  if (p.competencia) partes.push({ clave: "Competencia", puntos: -15, max: 0, motivo: `Ya trabaja con ${p.competencia}` });
  if (p.cerrado) partes.push({ clave: "Estado", puntos: -30, max: 0, motivo: "Cerrado temporal o definitivamente" });
  const total = clamp(partes.reduce((a, b) => a + b.puntos, 0) + 10, 1, 99);
  return { total, nivel: p.cliente ? "cliente" : total >= 70 ? "verde" : total >= 45 ? "amarillo" : "rojo", partes };
}

function mapPlace(x) {
  const sector = sectorDe(x.types, x.primaryType);
  const p = {
    id: x.id, nombre: x.displayName?.text || "Sin nombre", direccion: x.formattedAddress || "",
    lat: x.location?.latitude, lon: x.location?.longitude, tipo: x.primaryTypeDisplayName?.text || x.primaryType || "",
    sector, maps: x.googleMapsUri, cerrado: x.businessStatus && x.businessStatus !== "OPERATIONAL",
    ...señalesDemo(x.id),
  };
  p.score = puntuar(p);
  return p;
}

async function buscarCelda(rect, key) {
  const ref = db.doc(`cacheBusquedas/${key}`);
  const s = await ref.get();
  if (s.exists && fresh(s.data().ts)) return s.data().places;
  const byId = new Map();
  await Promise.all(QUERIES.map(async (q) => {
    let token;
    for (let page = 0; page < 2; page++) {
      const body = { textQuery: q, languageCode: "es", regionCode: "ES", pageSize: 20, locationRestriction: { rectangle: rect } };
      if (token) body.pageToken = token;
      const j = await places("places:searchText", body, LIST_MASK);
      (j.places || []).forEach((x) => byId.set(x.id, x));
      token = j.nextPageToken; if (!token) break;
    }
  }));
  const list = [...byId.values()];
  await ref.set({ ts: new Date().toISOString(), places: list });
  return list;
}

async function buscar({ lat, lon, radio = 300, poligono }) {
  let rect, filtro;
  if (poligono?.length > 2) {
    const lats = poligono.map((p) => p[1]), lons = poligono.map((p) => p[0]);
    rect = { low: { latitude: Math.min(...lats), longitude: Math.min(...lons) }, high: { latitude: Math.max(...lats), longitude: Math.max(...lons) } };
    const diag = haversine(rect.low.latitude, rect.low.longitude, rect.high.latitude, rect.high.longitude);
    if (diag > 6000) throw Object.assign(new Error("La zona es demasiado grande para la demo (máx. ~4 km de lado). Divídela en zonas más pequeñas."), { status: 400 });
    filtro = (p) => inPolygon(p.lat, p.lon, poligono);
  } else {
    radio = clamp(+radio || 300, 100, 1000);
    // Se ajusta el centro a una rejilla de ~250 m para que búsquedas cercanas compartan caché
    const g = 0.0025, la = Math.round(lat / g) * g, lo = Math.round(lon / g) * g;
    const dLat = radio / 111320, dLon = radio / (111320 * Math.cos(la * Math.PI / 180));
    rect = { low: { latitude: la - dLat, longitude: lo - dLon }, high: { latitude: la + dLat, longitude: lo + dLon } };
    filtro = (p) => haversine(lat, lon, p.lat, p.lon) <= radio * 1.15;
  }
  const key = hash(JSON.stringify(rect, (k, v) => typeof v === "number" ? +v.toFixed(4) : v));
  const raw = await buscarCelda(rect, key);
  return raw.map(mapPlace).filter((p) => p.lat && filtro(p)).sort((a, b) => b.score.total - a.score.total);
}

// ── Catastro (público y gratuito) ─────────────────────────────────
async function catastro(lat, lon) {
  try {
    const u = `https://ovc.catastro.meh.es/ovcservweb/OVCSWLocalizacionRC/OVCCoordenadas.asmx/Consulta_RCCOOR_Distancia?SRS=EPSG:4326&Coordenada_X=${lon}&Coordenada_Y=${lat}`;
    const x = await (await fetch(u)).text();
    const pc1 = x.match(/<pc1>([^<]+)/)?.[1], pc2 = x.match(/<pc2>([^<]+)/)?.[1];
    if (!pc1) return null;
    const ref = pc1 + pc2;
    const w = await (await fetch(`https://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx?service=wfs&version=2&request=getfeature&STOREDQUERIE_ID=GetBuildingByParcel&refcat=${ref}&srsname=EPSG::4326`)).text();
    const g = (tag) => w.match(new RegExp(`<${tag}[^>]*>([^<]+)<`))?.[1];
    const uso = g("bu-ext2d:currentUse");
    const USOS = { "1_residential": "Residencial", "2_agriculture": "Agrario", "3_industrial": "Industrial", "4_1_office": "Oficinas", "4_2_retail": "Comercial", "4_3_publicServices": "Servicios públicos" };
    return {
      referencia: ref,
      direccion: x.match(/<ldt>([^<]+)/)?.[1],
      uso: USOS[uso] || uso,
      superficie: +(g("bu-ext2d:value") || 0) || null,
      locales: +(g("bu-ext2d:numberOfBuildingUnits") || 0) || null,
      viviendas: +(g("bu-ext2d:numberOfDwellings") || 0) || 0,
      año: g("bu-core2d:beginning")?.slice(0, 4),
      url: `https://www1.sedecatastro.gob.es/CYCBienInmueble/OVCListaBienes.aspx?rc1=${pc1}&rc2=${pc2}`,
    };
  } catch (e) { logger.warn("Catastro: " + e.message); return null; }
}
function estimar(sector, cat) {
  if (!cat?.superficie) return null;
  const units = cat.locales || 1;
  // Si el edificio es de un solo uso y pocos locales se cuenta entero; si es un bloque con muchos locales, se estima un local
  let m2 = units <= 3 ? cat.superficie : cat.superficie / units * (cat.viviendas > 0 ? 1.6 : 1);
  m2 = clamp(Math.round(m2), 40, 20000);
  const empleados = clamp(Math.round(m2 / seed.SECTORES[sector].m2PorEmpleado), 2, 400);
  return { m2, empleados };
}

// ── Ficha ─────────────────────────────────────────────────────────
const DETAIL_MASK = "id,displayName,formattedAddress,location,types,primaryType,primaryTypeDisplayName,businessStatus,googleMapsUri,nationalPhoneNumber,internationalPhoneNumber,websiteUri,regularOpeningHours.weekdayDescriptions,rating,userRatingCount";
async function ficha(id) {
  if (!/^[\w-]{10,}$/.test(id)) throw Object.assign(new Error("Id no válido"), { status: 400 });
  const ref = db.doc(`cacheFichas/${id}`);
  const s = await ref.get();
  if (s.exists && fresh(s.data().ts, 14)) return s.data().ficha;
  const x = await places(`places/${id}?languageCode=es&regionCode=ES`, null, DETAIL_MASK, "GET", "fichas");
  const p = mapPlace(x);
  const [cat, clientes] = await Promise.all([catastro(p.lat, p.lon).catch(() => null), getClientes()]);
  const est = estimar(p.sector, cat);
  p.score = puntuar(p, { empleados: est?.empleados });
  const empleados = est?.empleados ?? EMPLEADOS_TIPICOS[p.sector];
  const parecidos = clientes.filter((c) => c.sector === p.sector)
    .map((c) => ({ ...c, distancia: Math.round(haversine(p.lat, p.lon, c.lat, c.lon)) }))
    .sort((a, b) => a.distancia - b.distancia).slice(0, 3);
  const botPorEmp = seed.SECTORES[p.sector].botPorEmpleadoMes;
  const bot = Math.max(2, Math.round(empleados * botPorEmp));
  const fuentes = Math.max(1, Math.ceil(empleados / 15));
  const cafe = ["oficina", "salud", "educacion"].includes(p.sector) && empleados >= 6;
  const f = {
    ...p,
    telefono: x.nationalPhoneNumber || null, telefonoInt: x.internationalPhoneNumber || null,
    web: x.websiteUri || null, horario: x.regularOpeningHours?.weekdayDescriptions || [],
    valoracion: x.rating || null, reseñas: x.userRatingCount || 0,
    catastro: cat, estimacion: { empleados, m2: est?.m2 || null, fuente: est ? "Catastro" : "Media del sector" },
    propuesta: {
      fuentes, botellonesMes: bot, cafe,
      lineas: [
        { producto: "Fuente de botellón (alquiler)", cantidad: fuentes, importe: +(fuentes * 9.9).toFixed(2) },
        { producto: "Botellón 18,9 L", cantidad: bot, importe: +(bot * 7.5).toFixed(2) },
        ...(cafe ? [{ producto: "Cafetera de oficina + cápsulas", cantidad: 1, importe: 29 }] : []),
      ],
    },
    parecidos: parecidos.map((c) => ({ nombre: c.nombre, ciudad: c.ciudad, empleados: c.empleados, botellonesMes: c.botellonesMes, desde: c.desde, distancia: c.distancia })),
  };
  f.propuesta.totalMes = +f.propuesta.lineas.reduce((a, b) => a + b.importe, 0).toFixed(2);
  await ref.set({ ts: new Date().toISOString(), ficha: f });
  return f;
}

// IA de la ficha aparte: la ficha se enseña al momento y el argumento llega después
async function fichaIA(id) {
  if (!/^[\w-]{10,}$/.test(id)) throw Object.assign(new Error("Id no válido"), { status: 400 });
  const ref = db.doc(`cacheFichas/${id}`);
  const s = await ref.get();
  if (!s.exists) throw Object.assign(new Error("Ficha no encontrada"), { status: 404 });
  const f = s.data().ficha;
  if (f.ia) return f.ia;
  const r = await gemini(
    `Eres jefe de ventas de una empresa de agua (fuentes y botellones) y café para empresas en España.
Escribe en español de España, en tono directo y práctico (presenta el número de empleados como estimación, no como dato), un argumento comercial de 2 o 3 frases para visitar este negocio, y 3 preguntas clave para la visita.
Negocio: ${f.nombre} (${f.tipo}, sector ${seed.SECTORES[f.sector].label}). Dirección: ${f.direccion}.
Empleados estimados: ${f.estimacion.empleados} (${f.estimacion.fuente}). Edificio: ${f.catastro ? `${f.catastro.uso}, ${f.catastro.superficie} m², año ${f.catastro.año}` : "sin datos"}.
Valoración Google: ${f.valoracion || "sin datos"} (${f.reseñas} reseñas). ${f.competencia ? "Ya tiene proveedor: " + f.competencia : "No se le conoce proveedor de agua."}
Propuesta: ${f.propuesta.fuentes} fuentes, ${f.propuesta.botellonesMes} botellones al mes${f.propuesta.cafe ? ", café" : ""}, ${f.propuesta.totalMes} €/mes.
Responde solo JSON: {"argumento": "...", "preguntas": ["...","...","..."]}`, { json: true });
  f.ia = parseJson(r.text);
  await ref.update({ "ficha.ia": f.ia });
  return f.ia;
}

// ── Noticias reales (Google News RSS, gratuito) analizadas por Gemini ──
function decode(s) {
  return String(s || "").replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}
async function googleNews(query, dias = 90) {
  try {
    const u = `https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:${dias}d`)}&hl=es&gl=ES&ceid=ES:es`;
    const x = await (await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 AquaRadar" } })).text();
    return [...x.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
      const medio = decode(it.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1]);
      let titulo = decode(it.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
      if (medio && titulo.endsWith(" - " + medio)) titulo = titulo.slice(0, -(medio.length + 3));
      const fecha = new Date(decode(it.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]));
      return { titulo, medio, url: decode(it.match(/<link>([\s\S]*?)<\/link>/)?.[1]), fecha: isNaN(fecha) ? null : fecha.toISOString().slice(0, 10) };
    }).filter((n) => n.titulo && n.url);
  } catch (e) { logger.warn("Google News: " + e.message); return []; }
}
function dedupe(list) {
  const seen = new Set();
  return list.filter((n) => { const k = n.titulo.toLowerCase().replace(/\W+/g, "").slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true; });
}
// Gemini solo puntúa y explica noticias reales de la lista (por índice): no puede inventar titulares ni enlaces
async function analizarNoticias(lista, contexto) {
  if (!lista.length) return [];
  const r = await gemini(
    `Eres jefe de ventas de una empresa de agua (fuentes y botellones) y café para empresas en España. ${contexto}
Estas son noticias reales (índice | fecha | medio | titular):
${lista.map((n, i) => `${i} | ${n.fecha || "?"} | ${n.medio} | ${n.titulo}`).join("\n")}
Para cada noticia que pueda dar una oportunidad comercial (apertura de negocios u oficinas, nuevas sedes, ampliaciones, contrataciones, obras y reformas, eventos con mucha gente, nuevos colegios o centros de salud, crecimiento de una empresa de la zona), devuelve su índice, relevancia 0-100, tipo y en una frase la oportunidad y la acción para el comercial.
Descarta las que no sirvan para vender (política general, sucesos, deportes...). No inventes datos que no estén en el titular.
Responde solo JSON: {"items":[{"i":0,"relevancia":80,"tipo":"apertura|ampliacion|traslado|empleo|obras|evento|empresa|otro","oportunidad":"","accion":""}]}`, { json: true });
  const j = parseJson(r.text) || {};
  return (j.items || []).filter((x) => lista[x.i]).map((x) => ({ ...lista[x.i], relevancia: clamp(+x.relevancia || 0, 0, 100), tipo: x.tipo || "otro", oportunidad: x.oportunidad || "", accion: x.accion || "" }))
    .sort((a, b) => b.relevancia - a.relevancia);
}
async function lugar(lat, lon) {
  const key = `${(+lat).toFixed(2)},${(+lon).toFixed(2)}`;
  const ref = db.doc(`cacheLugares/${key.replace(/[.,]/g, "_")}`);
  const s = await ref.get(); if (s.exists) return s.data();
  const j = await (await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&zoom=16&accept-language=es`, { headers: { "User-Agent": "AquaRadar-demo/1.0 (demo comercial)" } })).json();
  const a = j.address || {};
  const l = { barrio: a.neighbourhood || a.quarter || a.suburb || null, distrito: a.city_district || a.suburb || null, ciudad: a.city || a.town || a.village || a.municipality || null, provincia: a.province || a.state || null };
  await ref.set(l); return l;
}
function noticiasDemo(l) {
  const b = l.barrio || l.distrito || "el barrio", c = l.ciudad || "la ciudad";
  const hoy = new Date();
  const f = (d) => new Date(hoy - d * 864e5).toISOString().slice(0, 10);
  return [
    { titulo: `Una consultora tecnológica abrirá en ${b} una oficina para 120 empleados`, medio: "Noticia DEMO", fecha: f(3), tipo: "apertura", relevancia: 95, oportunidad: "Oficina nueva de 120 personas: necesitará agua y café desde el primer día.", accion: "Llamar esta semana a servicios generales antes de que firmen con otro proveedor." },
    { titulo: `Un nuevo gimnasio 24 horas de 1.500 m² se instala en ${b}`, medio: "Noticia DEMO", fecha: f(8), tipo: "apertura", relevancia: 88, oportunidad: "Los gimnasios gastan mucha agua: fuentes en sala y vestuarios.", accion: "Visitar la obra y pedir el contacto del gerente." },
    { titulo: `El Ayuntamiento de ${c} aprueba la reforma integral de las calles comerciales de ${b}`, medio: "Noticia DEMO", fecha: f(12), tipo: "obras", relevancia: 62, oportunidad: "Los comercios de la zona cambian de local o reforman: buen momento para entrar.", accion: "Recorrer la calle y hablar con los comercios afectados." },
    { titulo: `Una cadena de clínicas dentales contratará 40 profesionales en ${c}`, medio: "Noticia DEMO", fecha: f(15), tipo: "empleo", relevancia: 74, oportunidad: "Crecimiento de plantilla en un sector con salas de espera.", accion: "Ofrecer un acuerdo para toda la cadena." },
    { titulo: `Abre en ${b} un centro de coworking con 200 puestos`, medio: "Noticia DEMO", fecha: f(20), tipo: "apertura", relevancia: 90, oportunidad: "Un único contrato da servicio a decenas de empresas.", accion: "Proponer fuentes de red y café en las zonas comunes." },
  ].map((n) => ({ ...n, url: null, demo: true }));
}
async function noticiasZona({ lat, lon }) {
  if (!isFinite(+lat) || !isFinite(+lon)) throw Object.assign(new Error("Faltan coordenadas"), { status: 400 });
  const l = await lugar(lat, lon);
  const key = hash(`${l.barrio}|${l.distrito}|${l.ciudad}`);
  const ref = db.doc(`cacheNoticiasZona/${key}`);
  const s = await ref.get();
  if (s.exists && fresh(s.data().ts, 0.5)) return s.data().res;
  const c = l.ciudad || l.provincia || "";
  const zonas = [...new Set([l.barrio, l.distrito].filter(Boolean))];
  const consultas = [
    ...zonas.map((z) => `"${z}" ${c}`),
    `${c} abre nueva oficina OR sede OR clínica OR gimnasio OR academia`,
    `${c} empresa contratará OR ampliará plantilla`,
    `${c} apertura nuevo local negocio`,
    `${c} obras reforma calle comercios`,
  ];
  const listas = await Promise.all(consultas.map((q) => googleNews(q, 60)));
  const lista = dedupe(listas.flat()).sort((a, b) => (b.fecha || "").localeCompare(a.fecha || "")).slice(0, 45);
  let reales = [];
  try { reales = await analizarNoticias(lista, `El comercial trabaja en ${zonas.join(", ") || c} (${c}).`); } catch (e) { logger.warn("IA noticias zona: " + e.message); }
  const res = { lugar: l, consultas, revisadas: lista.length, noticias: reales, demo: noticiasDemo(l), generado: new Date().toISOString() };
  await ref.set({ ts: res.generado, res });
  return res;
}
async function noticias({ id, nombre, direccion, web }) {
  const key = hash(id || nombre);
  const ref = db.doc(`cacheNoticias/${key}`);
  const s = await ref.get();
  if (s.exists && fresh(s.data().ts)) return s.data().noticias;
  const ciudad = (direccion || "").split(",").slice(-2, -1)[0]?.replace(/\d+/g, "").trim() || "";
  const limpio = String(nombre).replace(/[^\p{L}\p{N} &'-]/gu, " ").replace(/\s+/g, " ").trim();
  const [a, b] = await Promise.all([googleNews(`"${limpio}"`, 730), googleNews(`${limpio} ${ciudad}`, 365)]);
  let lista = dedupe([...a, ...b]).slice(0, 25);
  // Gemini con Google Search para encontrar lo que no sale en prensa (web del negocio, anuncios...): solo se usan sus enlaces
  try {
    const r = await gemini(`Busca novedades recientes (aperturas, ampliaciones, traslados, contrataciones) de "${limpio}" en ${direccion}${web ? " (web " + web + ")" : ""}. Resume en 2 frases.`, { search: true });
    r.fuentes.forEach((f) => lista.push({ titulo: f.titulo || "Fuente web", medio: f.titulo || "Web", url: f.url, fecha: null, web: true }));
  } catch (e) { logger.warn("Búsqueda IA: " + e.message); }
  lista = dedupe(lista);
  let items = [];
  try { items = await analizarNoticias(lista, `Analiza noticias del negocio "${limpio}" (${direccion}). Da prioridad a las que hablen de este negocio en concreto.`); } catch (e) { logger.warn("IA noticias: " + e.message); }
  let gancho = null;
  if (items.length) {
    try {
      const g = await gemini(`Escribe en español de España una sola frase natural para abrir una llamada comercial a "${limpio}" mencionando esta noticia real: "${items[0].titulo}" (${items[0].medio}). No añadas datos que no estén en el titular.`);
      gancho = g.text.trim().replace(/^"|"$/g, "");
    } catch {}
  }
  const res = {
    resumen: items.length ? `${items.length} noticia(s) útiles de ${lista.length} revisadas en Google News y en la web.` : `No hay noticias publicadas de este negocio (revisadas ${lista.length}). Mira las noticias de la zona.`,
    gancho, noticias: items, revisadas: lista.length, generado: new Date().toISOString(),
  };
  await ref.set({ ts: res.generado, noticias: res });
  return res;
}

// ── Borradores y chat ─────────────────────────────────────────────
async function borrador({ tipo, ficha: f, comercial }) {
  const que = tipo === "llamada" ? "un guion de llamada en frío de menos de 1 minuto, con apertura, 2 preguntas y cierre para concertar visita"
    : tipo === "whatsapp" ? "un mensaje de WhatsApp breve y cercano (máx. 4 líneas)" : "un correo de primer contacto (asunto + cuerpo, máx. 120 palabras)";
  const r = await gemini(
    `Escribe ${que} en español de España, natural y sin sonar a plantilla, de ${comercial || "el comercial"} (empresa de agua en fuentes y botellones y café para empresas) para "${f.nombre}" (${f.tipo}, ${f.direccion}).
Datos: ${f.estimacion?.empleados} empleados aprox.; propuesta de ${f.propuesta?.fuentes} fuentes y ${f.propuesta?.botellonesMes} botellones/mes (${f.propuesta?.totalMes} €/mes); ${f.competencia ? "ya tiene proveedor (" + f.competencia + "): ofrece comparar sin compromiso" : "no se le conoce proveedor"}.
${f.gancho ? "Usa este gancho de una noticia reciente: " + f.gancho : ""}
Sin emojis, sin promesas falsas, sin datos inventados.`);
  return { texto: r.text.trim() };
}
async function chat({ mensajes = [], contexto = {} }) {
  const clientes = await getClientes();
  const resumenClientes = Object.entries(clientes.reduce((a, c) => ((a[c.sector] = a[c.sector] || []).push(c.botellonesMes), a), {}))
    .map(([s, v]) => `${seed.SECTORES[s].label}: ${v.length} clientes, media ${Math.round(v.reduce((a, b) => a + b, 0) / v.length)} botellones/mes`).join("; ");
  const visibles = (contexto.negocios || []).slice(0, 80).map((n) => `${n.nombre} | ${n.tipo} | ${n.sector} | ${n.score} pts | ${n.nivel}${n.competencia ? " | competencia" : ""} | ${n.distancia ?? "?"} m`).join("\n");
  const leads = (contexto.leads || []).slice(0, 40).map((l) => `${l.nombre} | ${l.estado} | próxima acción ${l.proximaAccion || "-"}`).join("\n");
  const news = (contexto.noticias || []).slice(0, 15).map((n) => `[${n.demo ? "DEMO, inventada de ejemplo" : "REAL"}] ${n.titulo} (${n.medio}) | relevancia ${n.relevancia} | ${n.oportunidad}`).join("\n");
  const system = `Eres «Aqua», el asistente de los comerciales de una empresa de agua (fuentes, botellones) y café para empresas en España. Hablas en español de España, breve y práctico.
Comercial: ${contexto.comercial || "desconocido"}. Productos y precios orientativos: ${seed.PRODUCTOS.map((p) => `${p.nombre} ${p.precio} €/${p.unidad}`).join("; ")}.
Cartera de clientes (datos de prueba): ${resumenClientes}.
Negocios que el comercial tiene ahora en el mapa (nombre | tipo | sector | puntuación | nivel | competencia | distancia):
${visibles || "ninguno"}
Oportunidades en su CRM:
${leads || "ninguna"}
Noticias de su zona. Cada una lleva [REAL] o [DEMO]: si citas una [DEMO] avisa de que es de ejemplo; las [REAL] son noticias publicadas y no lleven aviso:
${news || "ninguna cargada"}
Responde con datos de esta lista cuando pregunten por negocios; no inventes negocios ni cifras. Si algo no está en los datos, dilo.`;
  const contents = mensajes.slice(-12).map((m) => ({ role: m.rol === "yo" ? "user" : "model", parts: [{ text: String(m.texto).slice(0, 2000) }] }));
  const r = await gemini(contents, { system });
  return { texto: r.text.trim(), modelo: r.model };
}

// ── Router HTTP ───────────────────────────────────────────────────
const ips = new Map();
exports.api = onRequest({ cors: true, timeoutSeconds: 120, memory: "512MiB" }, async (req, res) => {
  try {
    const ip = req.ip || "x", now = Date.now(), w = (ips.get(ip) || []).filter((t) => now - t < 60000);
    w.push(now); ips.set(ip, w);
    if (w.length > 90) return res.status(429).json({ error: "Demasiadas peticiones, espera un minuto." });
    const path = req.path.replace(/^\/api/, "") || "/";
    const b = req.body || {}, q = req.query || {};
    const comercial = String(q.comercial || b.comercial || "laura").replace(/[^\w-]/g, "").slice(0, 30);
    if (path === "/init") {
      await ensureSeed();
      const [cs, clientes, zonas, leads] = await Promise.all([
        comercialesCache || db.collection("comerciales").get().then((r) => (comercialesCache = r.docs.map((d) => d.data()))),
        getClientes(),
        db.collection(`comerciales/${comercial}/zonas`).get().then((r) => r.docs.map((d) => ({ id: d.id, ...d.data() }))),
        db.collection("leads").where("comercial", "==", comercial).get().then((r) => r.docs.map((d) => ({ id: d.id, ...d.data() }))),
      ]);
      return res.json({ comerciales: cs, productos: seed.PRODUCTOS, sectores: seed.SECTORES, clientes, zonas, leads });
    }
    if (path === "/lugares") {
      const txt = String(q.q || "").trim().slice(0, 120);
      if (txt.length < 3) return res.json([]);
      const body = { textQuery: txt, languageCode: "es", regionCode: "ES", pageSize: 6 };
      if (isFinite(+q.lat) && isFinite(+q.lon) && q.lat) body.locationBias = { circle: { center: { latitude: +q.lat, longitude: +q.lon }, radius: 30000 } };
      const j = await places("places:searchText", body, "places.id,places.displayName,places.formattedAddress,places.location,places.primaryTypeDisplayName");
      return res.json((j.places || []).map((p) => ({ id: p.id, nombre: p.displayName?.text, direccion: p.formattedAddress, tipo: p.primaryTypeDisplayName?.text || "", lat: p.location?.latitude, lon: p.location?.longitude })));
    }
    if (path === "/buscar") return res.json({ negocios: await buscar(b) });
    if (path === "/fichaIA") return res.json(await fichaIA(String(q.id || b.id)));
    if (path === "/ficha") return res.json(await ficha(String(q.id || b.id)));
    if (path === "/noticias") return res.json(await noticias(b));
    if (path === "/noticiasZona") return res.json(await noticiasZona({ lat: q.lat ?? b.lat, lon: q.lon ?? b.lon }));
    if (path === "/borrador") return res.json(await borrador(b));
    if (path === "/chat") return res.json(await chat(b));
    if (path === "/zonas") {
      const col = db.collection(`comerciales/${comercial}/zonas`);
      if (req.method === "GET") return res.json((await col.get()).docs.map((d) => ({ id: d.id, ...d.data() })));
      if (req.method === "DELETE") { await col.doc(String(q.id)).delete(); return res.json({ ok: true }); }
      const z = { nombre: String(b.nombre || "Zona").slice(0, 60), tipo: b.tipo === "barrio" ? "barrio" : "dibujo", anillo: JSON.stringify(b.anillo || []), color: b.color || "#0f6fb3", creada: new Date().toISOString() };
      const ref = b.id ? col.doc(String(b.id)) : col.doc();
      await ref.set(z); return res.json({ id: ref.id, ...z });
    }
    if (path === "/leads") {
      const col = db.collection("leads");
      if (req.method === "GET") return res.json((await col.where("comercial", "==", comercial).get()).docs.map((d) => ({ id: d.id, ...d.data() })));
      if (req.method === "DELETE") { await col.doc(String(q.id)).delete(); return res.json({ ok: true }); }
      const id = String(b.id || b.placeId || col.doc().id).replace(/[^\w-]/g, "");
      const l = {
        placeId: b.placeId || null, nombre: String(b.nombre || "").slice(0, 120), sector: b.sector || "otros", tipo: b.tipo || "",
        direccion: b.direccion || "", telefono: b.telefono || null, lat: +b.lat || null, lon: +b.lon || null, comercial,
        estado: b.estado || "visitar", nota: String(b.nota || "").slice(0, 1000), proximaAccion: b.proximaAccion || null,
        potencialMes: +b.potencialMes || null, score: +b.score || null, actualizado: new Date().toISOString(),
      };
      await col.doc(id).set(l, { merge: true }); return res.json({ id, ...l });
    }
    res.status(404).json({ error: "Ruta no encontrada" });
  } catch (e) {
    logger.error(e);
    res.status(e.status || 500).json({ error: e.message });
  }
});
