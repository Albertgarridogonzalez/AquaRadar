// Datos de prueba (ficticios) para la demo de AquaRadar. No son datos reales de Aquaservice.
"use strict";

const SECTORES = {
  oficina: { label: "Oficinas y despachos", m2PorEmpleado: 12, botPorEmpleadoMes: 0.9 },
  salud: { label: "Salud y clínicas", m2PorEmpleado: 18, botPorEmpleadoMes: 1.3 },
  deporte: { label: "Gimnasios y deporte", m2PorEmpleado: 60, botPorEmpleadoMes: 4.0 },
  educacion: { label: "Educación y academias", m2PorEmpleado: 25, botPorEmpleadoMes: 1.6 },
  industria: { label: "Industria, talleres y almacenes", m2PorEmpleado: 45, botPorEmpleadoMes: 1.8 },
  atencion: { label: "Atención al público", m2PorEmpleado: 20, botPorEmpleadoMes: 1.4 },
  comercio: { label: "Comercio", m2PorEmpleado: 30, botPorEmpleadoMes: 0.6 },
  horeca: { label: "Hostelería", m2PorEmpleado: 15, botPorEmpleadoMes: 0.3 },
  otros: { label: "Otros", m2PorEmpleado: 25, botPorEmpleadoMes: 0.6 },
};

const PRODUCTOS = [
  { id: "fuente-botellon", nombre: "Fuente de botellón (alquiler)", precio: 9.9, unidad: "mes" },
  { id: "fuente-red", nombre: "Fuente conectada a red con filtro", precio: 24.9, unidad: "mes" },
  { id: "botellon-18", nombre: "Botellón 18,9 L", precio: 7.5, unidad: "unidad" },
  { id: "cafe-oficina", nombre: "Cafetera de oficina + cápsulas", precio: 29.0, unidad: "mes" },
  { id: "vasos", nombre: "Vasos compostables (caja 1.000)", precio: 18.0, unidad: "caja" },
];

const COMPETIDORES = ["Competidor A (botellón)", "Competidor B (fuentes de red)", "Competidor C (regional)"];

const COMERCIALES = [
  { id: "laura", nombre: "Laura Martín", zonaBase: "Madrid centro", color: "#0f6fb3" },
  { id: "javier", nombre: "Javier Soler", zonaBase: "Barcelona y Vallès", color: "#7c3aed" },
  { id: "marta", nombre: "Marta Ibáñez", zonaBase: "Valencia", color: "#db2777" },
];

const CIUDADES = [
  { nombre: "Madrid", lat: 40.4203, lon: -3.7058, comercial: "laura" },
  { nombre: "Madrid", lat: 40.4469, lon: -3.6921, comercial: "laura" },
  { nombre: "Barcelona", lat: 41.3926, lon: 2.1640, comercial: "javier" },
  { nombre: "Terrassa", lat: 41.5630, lon: 2.0089, comercial: "javier" },
  { nombre: "Valencia", lat: 39.4699, lon: -0.3763, comercial: "marta" },
  { nombre: "Sevilla", lat: 37.3891, lon: -5.9845, comercial: "laura" },
  { nombre: "Bilbao", lat: 43.2630, lon: -2.9350, comercial: "javier" },
  { nombre: "Zaragoza", lat: 41.6488, lon: -0.8891, comercial: "marta" },
];

const NOMBRES = {
  oficina: ["Asesoría Ríos", "Gestoría Alameda", "Abogados Del Valle", "Consultora Nexo", "Coworking Faro", "Seguros Prado", "Inmobiliaria Arce"],
  salud: ["Clínica Dental Sonrisa", "Fisioterapia Avance", "Centro Médico Plaza", "Clínica Veterinaria Huellas", "Óptica Visión"],
  deporte: ["Gimnasio Impulso", "Box CrossFit Norte", "Centro Yoga Loto", "Club de Pádel Raqueta"],
  educacion: ["Academia Saber", "Escuela de Idiomas Babel", "Colegio Los Olivos", "Autoescuela Ruta"],
  industria: ["Talleres Mecánicos Hnos. Gil", "Almacenes Logísticos Delta", "Imprenta Tinta", "Carpintería Roble"],
  atencion: ["Hotel Plaza Mayor", "Residencia Los Álamos", "Centro Cívico Vecinal"],
  comercio: ["Ferretería Clavo", "Tienda Deportes Meta"],
};

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clientes() {
  const r = rng(20261214);
  const out = [];
  const sectores = Object.keys(NOMBRES);
  let n = 0;
  for (const c of CIUDADES) {
    for (let i = 0; i < 9; i++) {
      const sector = sectores[Math.floor(r() * sectores.length)];
      const lista = NOMBRES[sector];
      const nombre = `${lista[Math.floor(r() * lista.length)]} ${c.nombre}`;
      const empleados = Math.round(4 + r() * (sector === "oficina" || sector === "educacion" ? 70 : 30));
      const bot = Math.max(2, Math.round(empleados * SECTORES[sector].botPorEmpleadoMes * (0.7 + r() * 0.6)));
      const fuentes = Math.max(1, Math.ceil(empleados / 15));
      out.push({
        id: `cli-${String(++n).padStart(3, "0")}`,
        nombre,
        sector,
        ciudad: c.nombre,
        lat: +(c.lat + (r() - 0.5) * 0.03).toFixed(6),
        lon: +(c.lon + (r() - 0.5) * 0.04).toFixed(6),
        comercial: c.comercial,
        empleados,
        botellonesMes: bot,
        fuentes,
        cafe: r() < 0.35,
        desde: 2014 + Math.floor(r() * 12),
        facturacionMes: Math.round(fuentes * 9.9 + bot * 7.5 + (r() < 0.35 ? 29 : 0)),
        satisfaccion: Math.round(70 + r() * 30),
        demo: true,
      });
    }
  }
  return out;
}

function leads() {
  // Algunas oportunidades ya trabajadas por los comerciales, para que el CRM no salga vacío.
  const estados = ["visitar", "visitado", "interesado", "presupuesto", "ganado", "perdido"];
  const r = rng(77);
  return clientes().slice(0, 18).map((c, i) => ({
    id: `seed-${i}`,
    placeId: null,
    nombre: c.nombre.replace(/^(\S+)/, "Nuevo $1"),
    sector: c.sector,
    lat: c.lat + 0.004,
    lon: c.lon - 0.003,
    comercial: c.comercial,
    estado: estados[Math.floor(r() * estados.length)],
    nota: "Oportunidad de ejemplo (datos de prueba)",
    proximaAccion: new Date(Date.now() + Math.floor(r() * 14) * 864e5).toISOString().slice(0, 10),
    potencialMes: Math.round(40 + r() * 260),
    actualizado: new Date().toISOString(),
    demo: true,
  }));
}

module.exports = { SECTORES, PRODUCTOS, COMPETIDORES, COMERCIALES, clientes, leads };
