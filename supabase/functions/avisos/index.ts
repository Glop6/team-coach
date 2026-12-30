// =====================================================================
//  TEAM COACH · Edge Function "avisos" (Cambio 54): envía los avisos a los dispositivos (Web Push)
//  Quién recibe qué, cuándo y cuántos lo decide la base (supabase/37_app_instalable.sql); aquí solo se envía.
//  Acciones:
//    despachar  (la base, con x-cron-secret)  → envía lo que esté listo en la cola
//    entendido  (botón del aviso, con su clave de un solo uso) → confirma la asignación
//    clave      (con sesión) → clave pública VAPID para activar los avisos
//    probar     (con sesión) → aviso de prueba a los dispositivos propios
//  Publicar con "Verify JWT" DESACTIVADO: valida a quien llama por su cuenta.
//  Secretos (Edge Functions → Secrets):
//    VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY   (se crean con: npx web-push generate-vapid-keys)
//    VAPID_SUBJECT                         ("mailto:…", correo de contacto que exigen Apple y Google)
// =====================================================================
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const PUBLICA = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const PRIVADA = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const CONTACTO = Deno.env.get("VAPID_SUBJECT") ?? "";
const configurado = !!(PUBLICA && PRIVADA && CONTACTO);
if (configurado) webpush.setVapidDetails(CONTACTO, PUBLICA, PRIVADA);

type Sub = { id: string; endpoint: string; p256dh: string; auth: string };

/** Envía a todos los dispositivos. "muertas": suscripciones que ya no existen (404/410) y se borran. */
async function enviar(subs: Sub[], datos: unknown, alta: boolean, segundos: number) {
  const ok: string[] = [], muertas: string[] = [], errores: string[] = [];
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(datos),
        { TTL: segundos, urgency: alta ? "high" : "normal", timeout: 10000 });
      ok.push(s.id);
    } catch (e) {
      const st = (e as { statusCode?: number }).statusCode;
      if (st === 404 || st === 410) muertas.push(s.id);
      else errores.push(`${new URL(s.endpoint).host}: ${st ?? (e as Error).message}`);
    }
  }));
  if (errores.length) console.error("avisos:", errores.join(" · "));
  return { ok, muertas, errores };
}

async function despachar() {
  const { data, error } = await admin.rpc("avisos_tomar");
  if (error) throw new Error(error.message);
  const lista = (data ?? []) as { id: string; subs: Sub[]; alta: boolean; segundos: number; datos: unknown }[];
  let enviados = 0;
  for (let i = 0; i < lista.length; i += 10) {
    await Promise.all(lista.slice(i, i + 10).map(async (a) => {
      const r = await enviar(a.subs, a.datos, a.alta, a.segundos);
      const { error: e } = await admin.rpc("avisos_resultado", { p_id: a.id, p_ok: r.ok.length > 0, p_muertas: r.muertas, p_ok_subs: r.ok });
      if (e) console.error("avisos_resultado:", e.message);
      if (r.ok.length) enviados++;
    }));
  }
  return { tomados: lista.length, enviados };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const secreto = req.headers.get("x-cron-secret");
    if (secreto) {
      const { data } = await admin.from("bamboo_private").select("value").eq("key", "cron_secret").maybeSingle();
      if (!data?.value || data.value !== secreto) return json({ error: "No autorizado." }, 401);
      if (!configurado) return json({ error: "Faltan los secretos VAPID en Supabase (Edge Functions → Secrets)." }, 500);
      return json(await despachar());
    }
    if (body.action === "entendido") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.id)) || !/^[0-9a-f]{64}$/.test(String(body.token))) return json({ error: "No autorizado." }, 401);
      const { data, error } = await admin.rpc("avisos_entendido", { p_id: body.id, p_token: body.token });
      if (error) throw new Error(error.message);
      return data ? json({ ok: true }) : json({ error: "Este aviso ya no es válido." }, 409);
    }

    const { data: { user } } = await admin.auth.getUser((req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, ""));
    if (!user) return json({ error: "Sesión inválida. Vuelve a iniciar sesión." }, 401);
    const { data: me } = await admin.from("profiles").select("disabled, lang").eq("id", user.id).maybeSingle();
    if (!me || me.disabled) return json({ error: "Tu acceso está desactivado." }, 403);
    if (!configurado) return json({ error: "Faltan los secretos VAPID en Supabase (Edge Functions → Secrets)." }, 500);
    if (body.action === "clave") return json({ clave: PUBLICA });
    if (body.action === "probar") {
      const { data: subs } = await admin.from("push_subs").select("id,endpoint,p256dh,auth").eq("user_id", user.id);
      const r = await enviar((subs ?? []) as Sub[], { id: "prueba", tipo: "prueba", url: "#/", lang: me.lang, titulo: me.lang === "es" ? "Los avisos funcionan" : "Notifications are working" }, true, 300);
      if (r.muertas.length) await admin.from("push_subs").delete().in("id", r.muertas);
      return json({ enviados: r.ok.length, errores: r.errores });
    }
    return json({ error: "Acción desconocida." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
