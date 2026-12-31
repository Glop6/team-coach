// =====================================================================
//  Cambio 66: carga de Rendimiento
//  · Se pide al abrir la sección, no al entrar a la app. A la persona del equipo, al entrar solo si hace falta para saber si
//    el menú muestra "Mi rendimiento".
//  · Primero se ve la copia de este dispositivo; después se pregunta a la base si hay algo nuevo (perf.rendimiento contesta "igual").
//  · Si falla, sigue a la vista lo que ya había, con un código corto. Los reintentos cancelan el pedido anterior y salen en
//    momentos distintos en cada dispositivo.
// =====================================================================
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { rangoPerf } from "./rendimiento.js";
import { anotarError, mandarErrores } from "./perf/errores.js";
import { VERSION } from "./feedback.js";

const LIMITE = 20000;            // más que lo que puede tardar la base (10 s de cola + 8 s de consulta): no se pide otra vez mientras sigue trabajando
const VIGENTE = 5 * 60000;       // al volver a la sección antes de esto, no se pregunta de nuevo
const DIA = 24 * 3600000;
const PARTES = ["people", "casos", "qa", "horario", "entregables"];
const azar = (ms) => ms * (0.5 + Math.random());

/** Junta lo que llegó con lo que ya había: una parte que falló conserva su versión anterior. null = falta lo básico. */
export function juntar(nuevo, antes) {
  const errores = nuevo.errores ?? [], out = { ...nuevo, errores: errores.map((e) => ({ ...e, anterior: !!antes?.[e.seccion] })) };
  for (const { seccion } of errores) out[seccion] = antes?.[seccion] ?? null;
  if (!out.people || !out.casos) return null;
  for (const p of PARTES) out[p] = out[p] ?? [];
  return out;
}

export function usePerf(api, { listo, isMember, personId, abierta }) {
  const [perf, setPerf] = useState(null);
  const datos = useRef(null), copia = useRef(null), vuelta = useRef(0), control = useRef(null), visto = useRef(0);

  const pedir = useCallback(async () => {
    if (!api.loadPerf) return setPerf({ available: false, error: "demo" });
    const v = ++vuelta.current;
    control.current?.abort();
    await copia.current;
    for (const espera of [2000, 5000, 15000, null]) {
      if (v !== vuelta.current) return;
      const c = control.current = new AbortController(), reloj = setTimeout(() => c.abort(), LIMITE);
      let r = await api.loadPerf({ ...rangoPerf(), version: datos.current?.version ?? null, signal: c.signal }).catch((e) => ({ available: false, error: e.message, codigo: "PERF-SQL" }));
      clearTimeout(reloj);
      if (v !== vuelta.current) return;
      if (r.available) {
        for (const e of r.errores ?? []) anotarError({ ...e, version: VERSION });
        const nuevo = r.igual ? { ...datos.current, errores: [] } : juntar(r, datos.current);
        if (nuevo) {
          const entero = !nuevo.errores.length;
          visto.current = entero ? Date.now() : 0;
          datos.current = { ...nuevo, version: entero ? nuevo.version : null, at: Date.now() };
          setPerf({ ...datos.current, fallo: null });
          if (entero) api.perfGuardar?.(datos.current);
          mandarErrores((l) => api.registrarErrores(l));
          return;
        }
        const e = r.errores.find((x) => x.seccion === "people" || x.seccion === "casos");
        r = { available: false, error: e.detalle, codigo: e.codigo };
      } else anotarError({ codigo: r.codigo, detalle: r.error, version: VERSION });
      console.error("Rendimiento:", r.codigo, r.error);
      const reintentando = espera != null;
      setPerf(datos.current ? { ...datos.current, fallo: r.codigo, reintentando } : { ...r, reintentando });
      if (!reintentando) return;
      await new Promise((ok) => setTimeout(ok, azar(espera)));
    }
  }, []);

  // Al entrar: la copia del dispositivo, sin pedir nada a la base
  useEffect(() => {
    if (!listo) return;
    let vivo = true;
    copia.current = Promise.resolve(api.perfLeer?.()).catch(() => null).then((c) => {
      if (!vivo || !c?.people || !c.casos) return;
      datos.current = c;
      setPerf({ ...c, available: true, errores: [], fallo: null });
    });
    if (isMember) copia.current.then(() => {
      const c = datos.current, mio = c?.people.find((p) => p.tc_person_id === personId);
      const tiene = !!mio && c.casos.some((x) => x.person_id === mio.id && x.casos > 0);
      if (vivo && !(tiene && Date.now() - c.at < DIA)) pedir();
    });
    return () => { vivo = false; vuelta.current++; control.current?.abort(); datos.current = null; visto.current = 0; };
  }, [listo, isMember, personId]);

  // Al abrir la sección, al volver la conexión o al volver a la app con la sección abierta
  useEffect(() => {
    if (!listo || !abierta) return;
    const ver = () => { if (Date.now() - visto.current > VIGENTE && navigator.onLine && document.visibilityState === "visible") pedir(); };
    if (Date.now() - visto.current > VIGENTE) pedir();
    document.addEventListener("visibilitychange", ver); addEventListener("online", ver);
    return () => { document.removeEventListener("visibilitychange", ver); removeEventListener("online", ver); };
  }, [listo, abierta, isMember, personId]);

  return [perf, pedir];
}
