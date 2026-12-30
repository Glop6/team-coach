// Compila la app (npm run build): app.js, los manifests y sw.js.
// sw.js lleva la huella de cada archivo de la app: si algo cambió, la versión cambia y la app avisa "Hay una actualización".
// Para apuntar a una copia local: SUPABASE_URL=… SUPABASE_KEY=… SALIDA=carpeta node scripts/build.mjs
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const raiz = new URL("../", import.meta.url).pathname;
const salida = process.env.SALIDA ? process.env.SALIDA.replace(/\/?$/, "/") : raiz;
const comun = { bundle: true, format: "esm", minify: true, logLevel: "warning", plugins: [] };
if (process.env.SUPABASE_URL) {
  if (salida === raiz) throw new Error("Con SUPABASE_URL hay que indicar SALIDA: la copia de prueba no reemplaza la app publicada.");
  comun.plugins.push({ name: "config-local", setup(b) {
    b.onLoad({ filter: /src\/config\.js$/ }, () => ({ loader: "js", contents:
      `export const SUPABASE_URL=${JSON.stringify(process.env.SUPABASE_URL)};export const SUPABASE_KEY=${JSON.stringify(process.env.SUPABASE_KEY)};export const PERF_DASHBOARD_URL="dashboard/";` }));
  } });
}
if (salida !== raiz) {
  mkdirSync(salida, { recursive: true });
  for (const f of ["index.html", "styles.css", "icons"]) cpSync(raiz + f, salida + f, { recursive: true });
}

// Manifests: uno por combinación de atajos (cada quien ve solo lo que puede usar). El mismo "id" = la misma app.
const atajo = (name, url) => ({ name, url: "./#/" + url, icons: [{ src: "icons/icon-192.png", sizes: "192x192", type: "image/png" }] });
const TAREAS = atajo("Mis tareas", "pendientes"), ASIGNAR = atajo("Asignar", "asignar");
const LIDER = [atajo("Nueva idea", "nueva-idea"), atajo("Nuevo kudo", "nuevo-kudo")];
const manifests = { persona: [TAREAS], "persona-asigna": [TAREAS, ASIGNAR], lider: [TAREAS, ...LIDER], "lider-asigna": [TAREAS, ASIGNAR, ...LIDER] };
for (const [k, shortcuts] of Object.entries(manifests)) {
  writeFileSync(`${salida}manifest-${k}.webmanifest`, JSON.stringify({
    id: "./", name: "Team Coach", short_name: "Team Coach", start_url: "./", scope: "./", display: "standalone",
    background_color: "#f4f6fa", theme_color: "#16233f", shortcuts,
    icons: [{ src: "icons/icon-192.png", sizes: "192x192", type: "image/png" }, { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }],
  }, null, 1) + "\n");
}

await build({ ...comun, entryPoints: [raiz + "src/main.js"], outfile: salida + "app.js" });

const archivos = {};
for (const f of ["index.html", "app.js", "styles.css", ...Object.keys(manifests).map((k) => `manifest-${k}.webmanifest`),
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png", "icons/badge-96.png"])
  archivos[f] = createHash("sha256").update(readFileSync(salida + f)).digest("hex");
const version = createHash("sha256").update(JSON.stringify(archivos) + readFileSync(raiz + "src/sw.js")).digest("hex").slice(0, 12);
await build({ ...comun, format: "iife", entryPoints: [raiz + "src/sw.js"], outfile: salida + "sw.js", define: { VERSION: JSON.stringify(version), ARCHIVOS: JSON.stringify(archivos) } });
console.log(`Listo: versión ${version}`);
