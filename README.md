# AquaRadar · demo de prospección comercial

Demo para comerciales de agua y café para empresas: mapa con los negocios de alrededor, puntuados por interés, ficha con datos de Google y del Catastro, noticias locales reales analizadas con IA, zonas por comercial, CRM, ruta del día, panel y asistente.

- **Web:** https://albertgarridogonzalez.github.io/AquaRadar/ (frontend estático en la raíz: `index.html`, `app.js`, `app.css`)
- **Backend:** Firebase Functions (`functions/`), proyecto `aquaradar-zaorit`, región `europe-southwest1`
- **Datos:** Google Places (API nueva, sin clave, con la cuenta de servicio), Catastro (público), Google News RSS, OpenStreetMap (Nominatim y Photon), Gemini `gemini-3.5-flash-lite` en Vertex AI
- **Datos de prueba:** comerciales, clientes, oportunidades, proveedor actual y noticias demo son ficticios (`functions/seed.js`)

## Gasto
- Límite de inversión de 5 €/mes en Vertex AI (facturación «aqua»).
- Topes diarios en el código: 150 búsquedas y 30 fichas de Places, 600 llamadas a Gemini; caché en Firestore.

## Desplegar
```
firebase deploy --only functions,firestore:rules --project aquaradar-zaorit
git push   # GitHub Pages publica el frontend
```
