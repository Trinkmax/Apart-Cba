"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleDollarSign, Copy, Download, KeyRound, Loader2, ScrollText, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { MetaBadge } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { toastActionFailure } from "@/lib/action-failure";
import { deleteArcaConnection, disconnectMercadoPago, setMpSyncFrom, setPointOfSale, startArcaConnection, testArcaConnection, uploadArcaCertificate } from "@/lib/actions/admin-integrations";
import { formatCuit } from "@/lib/admin/cuit";
import { ARCA_CREDENTIAL_META, MP_STATUS_META, agoLabel } from "@/lib/admin/labels";
import { shortDay } from "@/lib/admin/periods";
import type { AdminArcaCredential, AdminArcaPointOfSale, MpConnectionStatus } from "@/lib/admin/types";

type EntityOpt = { id: string; name: string; cuit: string | null };

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copiado.`);
  } catch {
    toast.error("No se pudo copiar. Seleccionalo y copialo a mano.");
  }
}

function Step({ n, title, done, active, children }: { n: number; title: string; done: boolean; active: boolean; children?: React.ReactNode }) {
  return (
    <li className={cn("rounded-2xl border p-4", active ? "bg-card" : "bg-muted/30", done && !active && "opacity-80")}>
      <div className="flex items-center gap-2.5">
        <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-[12.5px] font-semibold", done ? "bg-emerald-500 text-white" : active ? "bg-indigo-600 text-white" : "bg-muted text-muted-foreground")}>
          {done ? <CheckCircle2 size={15} /> : n}
        </span>
        <h3 className="text-[14px] font-semibold tracking-tight">{title}</h3>
      </div>
      {children ? <div className="mt-3 space-y-3 pl-[38px] text-[13px] leading-relaxed">{children}</div> : null}
    </li>
  );
}

/** Una conexión con ARCA, paso a paso: pedido → certificado → autorización → prueba. */
function ArcaConnection({ credential, entity, pointsOfSale }: { credential: AdminArcaCredential; entity: EntityOpt | undefined; pointsOfSale: AdminArcaPointOfSale[] }) {
  const router = useRouter();
  const [pem, setPem] = React.useState("");
  const [busy, setBusy] = React.useState<null | "cert" | "test" | "delete">(null);
  const hasCert = Boolean(credential.certificate_pem);
  const wsfe = credential.services?.wsfe;
  const wscdc = credential.services?.wscdc;
  const tested = Boolean(wsfe || wscdc);
  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      toastActionFailure(e, "No se pudo completar");
    } finally {
      setBusy(null);
    }
  };
  const saveCert = () =>
    run("cert", async () => {
      const r = await uploadArcaCertificate(credential.id, pem);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Certificado guardado. Ahora probá la conexión.");
      setPem("");
      router.refresh();
    });
  const test = () =>
    run("test", async () => {
      const r = await testArcaConnection(credential.id);
      if (!r.ok) return void toast.error(r.error);
      const ok = [r.services.wsfe?.ok, r.services.wscdc?.ok].filter(Boolean).length;
      if (ok === 2) toast.success("ARCA conectado: facturación y verificación de comprobantes.");
      else if (ok === 1) toast.warning("Un servicio anda y el otro todavía no. Mirá el detalle.");
      else toast.error("ARCA todavía no deja entrar. Mirá el detalle de cada servicio.");
      router.refresh();
    });
  const remove = () =>
    run("delete", async () => {
      if (!window.confirm(`¿Quitar la conexión con ARCA de ${entity?.name ?? "este titular"}? Los comprobantes ya descargados quedan.`)) return;
      const r = await deleteArcaConnection(credential.id);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Conexión quitada.");
      router.refresh();
    });
  const download = () => {
    if (!credential.csr_pem) return;
    const url = URL.createObjectURL(new Blob([credential.csr_pem], { type: "application/pkcs10" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${credential.alias}.csr`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 20_000) return void toast.error("Ese archivo es demasiado grande para ser un certificado.");
    setPem(await file.text());
  };
  const expires = credential.certificate_not_after ? credential.certificate_not_after.slice(0, 10) : null;

  return (
    <section className="space-y-3 rounded-2xl border bg-card p-4 sm:p-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
            {entity?.name ?? "Titular"} <MetaBadge meta={ARCA_CREDENTIAL_META[credential.status]} />
          </h3>
          <p className="text-[12px] text-muted-foreground">
            CUIT {formatCuit(credential.cuit)} · alias <code className="rounded bg-muted px-1">{credential.alias}</code>
            {expires ? ` · el certificado vence el ${shortDay(expires)} ${expires.slice(0, 4)}` : ""}
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={remove} disabled={busy !== null} className="gap-1.5 text-muted-foreground">
          <Trash2 size={14} /> Quitar
        </Button>
      </header>

      <ol className="space-y-2.5">
        <Step n={1} title="Subí el pedido de certificado a ARCA" done={hasCert} active={!hasCert}>
          {!hasCert ? (
            <>
              <p className="text-muted-foreground">
                Ya generé la clave (queda guardada de forma segura acá, nunca sale) y este pedido. Entrá a ARCA con la clave fiscal de <strong className="text-foreground">{entity?.name}</strong> y abrí{" "}
                <strong className="text-foreground">Administración de Certificados Digitales</strong> (si no lo ves, adherilo desde «Administrador de Relaciones»). Tocá <strong className="text-foreground">Agregar alias</strong>, escribí el alias{" "}
                <code className="rounded bg-muted px-1 text-foreground">{credential.alias}</code>, subí este archivo y descargá el certificado (.crt) que te devuelve.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={download}>
                  <Download size={14} /> Descargar el pedido (.csr)
                </Button>
                <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => void copy(credential.alias, "Alias")}>
                  <Copy size={14} /> Copiar el alias
                </Button>
              </div>
            </>
          ) : null}
        </Step>

        <Step n={2} title="Pegá acá el certificado que te dio ARCA" done={hasCert} active={!hasCert}>
          {!hasCert ? (
            <>
              <Textarea value={pem} onChange={(e) => setPem(e.target.value)} rows={5} placeholder="-----BEGIN CERTIFICATE-----" className="font-mono text-[11.5px]" spellCheck={false} />
              <div className="flex flex-wrap items-center gap-2">
                <label className="cursor-pointer rounded-md border px-3 py-1.5 text-[12.5px] font-medium transition-colors hover:bg-muted">
                  O elegí el archivo .crt
                  <input type="file" accept=".crt,.pem,.cer,.txt" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
                </label>
                <Button type="button" size="sm" onClick={saveCert} disabled={busy !== null || !pem.includes("BEGIN CERTIFICATE")} className="bg-indigo-600 text-white hover:bg-indigo-700">
                  {busy === "cert" ? "Guardando…" : "Guardar el certificado"}
                </Button>
              </div>
            </>
          ) : null}
        </Step>

        <Step n={3} title="Autorizá los dos servicios y probá" done={Boolean(wsfe?.ok && wscdc?.ok)} active={hasCert}>
          {hasCert ? (
            <>
              <p className="text-muted-foreground">
                En ARCA, abrí <strong className="text-foreground">Administrador de Relaciones de Clave Fiscal</strong> → <strong className="text-foreground">Nueva Relación</strong> → Buscar → ARCA → <strong className="text-foreground">WebServices</strong>. Hacelo dos veces, una por servicio:{" "}
                <strong className="text-foreground">Facturación Electrónica</strong> y <strong className="text-foreground">Constatación de Comprobantes</strong>. En «Representante» elegí el <strong className="text-foreground">Computador Fiscal</strong>{" "}
                <code className="rounded bg-muted px-1 text-foreground">{credential.alias}</code> y confirmá.
              </p>
              {tested ? (
                <ul className="space-y-1.5">
                  {(
                    [
                      ["Facturación (lo que emitís por web service)", wsfe],
                      ["Verificación de comprobantes de proveedores", wscdc],
                    ] as const
                  ).map(([label, s]) => (
                    <li key={label} className="flex items-start gap-2 text-[12.5px]">
                      {s?.ok ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" /> : <XCircle size={15} className="mt-0.5 shrink-0 text-rose-500" />}
                      <span>
                        <span className="font-medium">{label}</span>
                        {s?.message ? <span className="block text-muted-foreground">{s.message}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <Button type="button" size="sm" onClick={test} disabled={busy !== null} className="gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700">
                {busy === "test" ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />} {tested ? "Probar de nuevo" : "Probar la conexión"}
              </Button>
              {credential.last_check_at ? <p className="text-[11.5px] text-muted-foreground">Última prueba: {agoLabel(credential.last_check_at)}.</p> : null}
            </>
          ) : null}
        </Step>
      </ol>

      {pointsOfSale.length > 0 ? (
        <div className="space-y-2 pt-1">
          <h4 className="text-[12px] font-semibold uppercase tracking-wider text-muted-foreground">Puntos de venta de web services</h4>
          <ul className="divide-y rounded-xl border">
            {pointsOfSale.map((p) => (
              <PointOfSaleRow key={p.id} p={p} />
            ))}
          </ul>
        </div>
      ) : wsfe?.ok ? (
        <p className="rounded-xl bg-amber-500/10 px-3 py-2.5 text-[12.5px] leading-relaxed text-amber-950 dark:text-amber-100">
          Este CUIT no tiene puntos de venta de web services: lo que factura (por «Comprobantes en línea» o el Facturador) ARCA no deja leerlo por acá. La facturación se trae importando «Mis Comprobantes» desde la pantalla Facturación. La verificación de comprobantes de proveedores sí funciona.
        </p>
      ) : null}
    </section>
  );
}

function PointOfSaleRow({ p }: { p: AdminArcaPointOfSale }) {
  const router = useRouter();
  const [label, setLabel] = React.useState(p.label ?? "");
  const save = async (patch: { label?: string | null; sync_enabled?: boolean }) => {
    try {
      const r = await setPointOfSale(p.id, patch);
      if (!r.ok) return void toast.error(r.error);
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo guardar");
    }
  };
  return (
    <li className="flex flex-wrap items-center gap-3 px-3 py-2">
      <span className="w-14 shrink-0 text-[13.5px] font-semibold tabular-nums">{String(p.number).padStart(5, "0")}</span>
      <Input value={label} onChange={(e) => setLabel(e.target.value)} onBlur={() => label.trim() !== (p.label ?? "") && void save({ label })} placeholder="Para qué se usa (opcional)" className="h-8 min-w-0 flex-1" maxLength={60} />
      <span className="text-[11.5px] text-muted-foreground">
        {p.emission_type ?? ""}
        {p.blocked ? " · bloqueado" : ""}
        {p.last_sync_error ? ` · ${p.last_sync_error.slice(0, 60)}` : p.last_sync_at ? ` · ${agoLabel(p.last_sync_at)}` : ""}
      </span>
      <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
        Traer <Switch checked={p.sync_enabled} onCheckedChange={(v) => void save({ sync_enabled: v })} aria-label={`Traer los comprobantes del punto de venta ${p.number}`} />
      </label>
    </li>
  );
}

export function ArcaPanel({ entities, credentials, pointsOfSale, slug, isOwner }: { entities: EntityOpt[]; credentials: AdminArcaCredential[]; pointsOfSale: AdminArcaPointOfSale[]; slug: string; isOwner: boolean }) {
  const router = useRouter();
  const production = credentials.filter((c) => c.environment === "produccion");
  const free = entities.filter((e) => !production.some((c) => c.entity_id === e.id));
  const [entityId, setEntityId] = React.useState(free.find((e) => e.cuit)?.id ?? "");
  const [alias, setAlias] = React.useState(`rentos-${slug}`.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 40));
  const [pending, setPending] = React.useState(false);
  const chosen = free.find((e) => e.id === entityId);

  const start = async () => {
    setPending(true);
    try {
      const r = await startArcaConnection({ entityId, environment: "produccion", alias });
      if (!r.ok) return void toast.error(r.error);
      toast.success("Listo el pedido de certificado. Seguí los pasos.");
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo generar el pedido");
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border bg-card p-4 sm:p-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          <ScrollText size={17} className="text-indigo-600" /> Para qué sirve conectar ARCA
        </h2>
        <ul className="mt-2 grid gap-1.5 text-[13px] leading-relaxed text-muted-foreground sm:grid-cols-2">
          <li>
            <strong className="text-foreground">Verificar facturas de proveedores:</strong> le pregunta a ARCA si el comprobante existe con ese CAE, ese número y ese importe.
          </li>
          <li>
            <strong className="text-foreground">Traer lo que facturás</strong> por punto de venta, si emitís por web service. Si usás «Comprobantes en línea» o el Facturador, se importa «Mis Comprobantes».
          </li>
        </ul>
        <p className="mt-2 text-[12px] text-muted-foreground">Se conecta con un certificado propio de cada CUIT. Es un trámite de diez minutos que se hace una sola vez; el certificado dura dos años.</p>
      </div>

      {production.map((c) => (
        <ArcaConnection key={c.id} credential={c} entity={entities.find((e) => e.id === c.entity_id)} pointsOfSale={pointsOfSale.filter((p) => p.entity_id === c.entity_id)} />
      ))}

      {isOwner && free.length > 0 ? (
        <section className="rounded-2xl border border-dashed p-4 sm:p-5">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold">
            <KeyRound size={16} className="text-indigo-600" /> {production.length ? "Conectar otro CUIT" : "Empezar"}
          </h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label>Titular</Label>
              <Select value={entityId} onValueChange={setEntityId}>
                <SelectTrigger>
                  <SelectValue placeholder="Elegí el titular" />
                </SelectTrigger>
                <SelectContent>
                  {free.map((e) => (
                    <SelectItem key={e.id} value={e.id} disabled={!e.cuit}>
                      {e.name}
                      {e.cuit ? ` · ${formatCuit(e.cuit)}` : " (cargale el CUIT en Titulares)"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="arca-alias">Alias (el nombre del certificado en ARCA)</Label>
              <Input id="arca-alias" value={alias} onChange={(e) => setAlias(e.target.value.replace(/[^A-Za-z0-9._-]/g, ""))} maxLength={40} />
            </div>
            <Button type="button" onClick={start} disabled={pending || !chosen?.cuit || alias.length < 3} className="bg-indigo-600 text-white hover:bg-indigo-700">
              {pending ? "Generando…" : "Generar el pedido de certificado"}
            </Button>
          </div>
        </section>
      ) : !isOwner && production.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Esto lo configura un administrador de la organización.</p>
      ) : null}
    </div>
  );
}

// ── Mercado Pago ─────────────────────────────────────────────────────────────

export type MpConnectionView = { id: string; nickname: string | null; email: string | null; status: MpConnectionStatus; account_name: string | null; last_sync_at: string | null; last_sync_error: string | null; sync_from: string | null; token_expires_at: string | null };

export function MercadoPagoPanel({
  configured,
  redirectUri,
  connections,
  isOwner,
  platformAdmin,
  today,
}: {
  configured: boolean;
  redirectUri: string;
  connections: MpConnectionView[];
  isOwner: boolean;
  /** Administra la plataforma (no sólo la organización): ve cómo se crea la aplicación de Mercado Pago. */
  platformAdmin: boolean;
  today: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  const act = async (key: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(key);
    try {
      const r = await fn();
      if (!r.ok) return void toast.error(r.error ?? "No se pudo.");
      toast.success(done);
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo completar");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border bg-card p-4 sm:p-5">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          <CircleDollarSign size={17} className="text-[#009ee3]" /> Cómo funciona
        </h2>
        <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-muted-foreground">
          Cada cuenta de Mercado Pago le da permiso a la aplicación del sistema para <strong className="text-foreground">leer</strong> sus movimientos. No se guarda ninguna contraseña y no se puede mover plata: sólo se traen los cobros, pagos, retiros e impuestos para compararlos con lo cargado en Caja. Se conectan desde{" "}
          <strong className="text-foreground">Cuentas</strong>, una por una, entrando con el usuario de cada una.
        </p>
        <div className={cn("mt-3 flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-[13px]", configured ? "bg-emerald-500/10 text-emerald-900 dark:text-emerald-200" : "bg-amber-500/10 text-amber-950 dark:text-amber-100")}>
          {configured ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> : <XCircle size={16} className="mt-0.5 shrink-0" />}
          <div className="min-w-0 space-y-1.5">
            {configured ? (
              <p className="font-semibold">La aplicación de Mercado Pago está cargada.</p>
            ) : platformAdmin ? (
              <>
                <p className="font-semibold">Falta crear la aplicación de Mercado Pago. Se hace una sola vez para todo el sistema:</p>
                <ol className="list-decimal space-y-1.5 pl-4 leading-relaxed">
                  <li>
                    En{" "}
                    <a href="https://www.mercadopago.com.ar/developers/panel/app" target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">
                      Mercado Pago Developers → Tus integraciones
                    </a>
                    , tocá <strong>Crear aplicación</strong>. Como solución elegí <strong>Checkout Pro</strong> (no hay una opción «sólo leer»: esa sirve) y de nombre poné el del sistema, que es lo que va a leer cada titular al autorizar su cuenta.
                  </li>
                  <li>
                    Abrí la aplicación, tocá <strong>Editar aplicación</strong> (en algunas dice «Editar datos») y bajá hasta <strong>Configuración avanzada</strong>. En <strong>URLs de redireccionamiento</strong> pegá exactamente la de abajo, tildá <strong>Usar el flujo de código de autorización con PKCE</strong>, dejá los permisos como vienen y guardá.
                  </li>
                  <li>
                    En <strong>Credenciales de producción</strong>, copiá el <strong>Client ID</strong> y el <strong>Client Secret</strong> a las variables <code>MP_CLIENT_ID</code> y <code>MP_CLIENT_SECRET</code> del servidor y volvé a desplegar.
                  </li>
                </ol>
              </>
            ) : (
              <>
                {/* A quien usa el sistema no se le piden pasos de servidor: eso lo hace la plataforma, una vez. */}
                <p className="font-semibold">Mercado Pago todavía no está habilitado en el sistema.</p>
                <p className="leading-relaxed">Lo habilita quien administra la plataforma, una sola vez. Mientras tanto se puede conciliar igual: bajá el reporte de la cuenta desde Mercado Pago y subilo en Conciliación.</p>
              </>
            )}
            {platformAdmin ? (
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 break-all rounded bg-background/70 px-2 py-1 text-[11.5px]">{redirectUri}</code>
                <button type="button" onClick={() => void copy(redirectUri, "URL de redireccionamiento")} className="inline-flex items-center gap-1 text-[12px] font-semibold underline-offset-2 hover:underline">
                  <Copy size={12} /> Copiar
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {connections.length > 0 ? (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
          {connections.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
                  {c.nickname ?? c.email ?? "Cuenta de Mercado Pago"} <MetaBadge meta={MP_STATUS_META[c.status]} />
                </p>
                <p className="truncate text-[12px] text-muted-foreground">
                  {[c.account_name ? `En Caja: ${c.account_name}` : "Sin cuenta de Caja", `sincronizada ${agoLabel(c.last_sync_at)}`, c.token_expires_at ? `el permiso se renueva solo hasta el ${shortDay(c.token_expires_at.slice(0, 10), today)}` : null].filter(Boolean).join(" · ")}
                </p>
                {c.last_sync_error ? <p className="mt-0.5 text-[12px] text-amber-700 dark:text-amber-300">{c.last_sync_error}</p> : null}
              </div>
              {isOwner && c.status !== "desconectada" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                    Traer desde
                    <Input
                      type="date"
                      defaultValue={c.sync_from?.slice(0, 10) ?? ""}
                      max={today}
                      className="h-8 w-[9.5rem]"
                      onChange={(e) => e.target.value && e.target.value !== c.sync_from?.slice(0, 10) && void act(`from-${c.id}`, () => setMpSyncFrom(c.id, e.target.value), "Listo: la próxima sincronización trae desde esa fecha.")}
                      disabled={busy !== null}
                    />
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-rose-600 hover:text-rose-700"
                    disabled={busy !== null}
                    onClick={() => window.confirm("¿Desconectar esta cuenta de Mercado Pago? Lo ya importado queda.") && void act(`off-${c.id}`, () => disconnectMercadoPago(c.id), "Cuenta desconectada.")}
                  >
                    Desconectar
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-1 text-[13px] text-muted-foreground">Todavía no hay cuentas conectadas. Se conectan desde Administración → Cuentas.</p>
      )}
    </div>
  );
}
