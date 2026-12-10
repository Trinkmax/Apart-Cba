"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeftRight, Building2, CircleDollarSign, Link2, Loader2, MoreHorizontal, RefreshCw, Unplug, UserRound, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MetaBadge, money } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { toastActionFailure } from "@/lib/action-failure";
import { setAccountEntity } from "@/lib/actions/admin";
import { connectMercadoPago, disconnectMercadoPago, syncMercadoPago } from "@/lib/actions/admin-integrations";
import { formatCuit } from "@/lib/admin/cuit";
import { ACCOUNT_TYPE_LABEL, MP_STATUS_META, TAX_CONDITION_LABEL, agoLabel, mpReportMessage, plural } from "@/lib/admin/labels";
import { adminHref } from "@/lib/admin/nav";
import type { MpConnectionStatus, TaxCondition } from "@/lib/admin/types";

export type BoardAccount = {
  id: string;
  name: string;
  type: string;
  currency: string;
  balance: number;
  entity_id: string | null;
  pending: number;
  hasStatement: boolean;
  connection: {
    id: string;
    nickname: string | null;
    status: MpConnectionStatus;
    last_sync_at: string | null;
    last_sync_error: string | null;
    /** Mercado Pago no entrega el reporte de liberaciones: entran los cobros, no los retiros ni los pagos. Trae lo que contestó. */
    onlyIncome: string | null;
    /** Pedido y esperando el reporte (el que trae las salidas): en qué anda, según Mercado Pago. */
    reportWaiting: string | null;
  } | null;
};

export type BoardEntity = { id: string; name: string; kind: "sociedad" | "persona"; color: string | null; cuit: string | null; tax_condition: TaxCondition | null; is_primary: boolean };

const NONE = "__none__";

function AccountCard({ a, entities, canEdit, isOwner, mpConfigured }: { a: BoardAccount; entities: BoardEntity[]; canEdit: boolean; isOwner: boolean; mpConfigured: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<null | "sync" | "connect" | "disconnect" | "entity">(null);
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
  const sync = () =>
    run("sync", async () => {
      const r = await syncMercadoPago(a.connection!.id);
      if (!r.ok) return void toast.error(r.error);
      const s = r.summary;
      toast.success(s.inserted ? `${plural(s.inserted, "movimiento nuevo", "movimientos nuevos")}${s.matched ? ` · ${s.matched} conciliados solos` : ""}.` : "Sin movimientos nuevos.", {
        description: mpReportMessage(s),
      });
      router.refresh();
    });
  const connect = () =>
    run("connect", async () => {
      const r = await connectMercadoPago(a.id);
      if (!r.ok) return void toast.error(r.error);
      window.location.assign(r.url);
    });
  const disconnect = () =>
    run("disconnect", async () => {
      if (!window.confirm(`¿Desconectar Mercado Pago de «${a.name}»? Se dejan de importar movimientos. Lo que ya se importó y concilió queda.`)) return;
      const r = await disconnectMercadoPago(a.connection!.id);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Cuenta desconectada.");
      router.refresh();
    });
  const setEntity = (value: string) =>
    run("entity", async () => {
      const r = await setAccountEntity(a.id, value === NONE ? null : value);
      if (!r.ok) return void toast.error(r.error);
      router.refresh();
    });

  const c = a.connection;
  const broken = c && (c.status === "reconectar" || c.status === "error");
  return (
    <li className={cn("flex flex-col gap-2.5 rounded-2xl border bg-card p-3.5", broken && "border-amber-400/70")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/dashboard/caja/${a.id}`} className="block truncate text-[13.5px] font-semibold hover:underline">
            {a.name}
          </Link>
          <p className="text-[11.5px] text-muted-foreground">
            {ACCOUNT_TYPE_LABEL[a.type] ?? a.type} · {a.currency}
          </p>
        </div>
        {canEdit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="-mr-1 -mt-1 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label={`Opciones de ${a.name}`}>
                {busy ? <Loader2 size={15} className="animate-spin" /> : <MoreHorizontal size={15} />}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">¿De quién es?</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={a.entity_id ?? NONE} onValueChange={setEntity}>
                {entities.map((e) => (
                  <DropdownMenuRadioItem key={e.id} value={e.id}>
                    {e.name}
                  </DropdownMenuRadioItem>
                ))}
                <DropdownMenuRadioItem value={NONE}>Sin titular</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href={adminHref.reconcile(a.id)}>
                  <ArrowLeftRight size={14} /> Conciliar esta cuenta
                </Link>
              </DropdownMenuItem>
              {isOwner && !c ? (
                <DropdownMenuItem onSelect={() => (mpConfigured ? void connect() : toast.message("Mercado Pago todavía no está habilitado en el sistema.", { description: "Se habilita una sola vez. Mirá Ajustes → Mercado Pago." }))}>
                  <Link2 size={14} /> Conectar Mercado Pago
                </DropdownMenuItem>
              ) : null}
              {isOwner && c ? (
                <>
                  {broken ? (
                    <DropdownMenuItem onSelect={() => void connect()}>
                      <Link2 size={14} /> Volver a conectar
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onSelect={() => void disconnect()} className="text-rose-600 focus:text-rose-600">
                    <Unplug size={14} /> Desconectar Mercado Pago
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <p className={cn("text-xl font-semibold tracking-tight tabular-nums", a.balance < -0.004 && "text-rose-600 dark:text-rose-400")}>{money(a.balance, a.currency)}</p>

      <div className="mt-auto flex flex-wrap items-center gap-1.5">
        {c ? (
          <>
            <MetaBadge meta={{ ...MP_STATUS_META[c.status], label: c.status === "activa" ? `Mercado Pago${c.nickname ? ` · ${c.nickname}` : ""}` : MP_STATUS_META[c.status].label }} />
            {c.status !== "reconectar" ? (
              <button type="button" onClick={sync} disabled={busy !== null} className="inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground" title={c.last_sync_error ?? `Última vez: ${agoLabel(c.last_sync_at)}`}>
                <RefreshCw size={11} className={busy === "sync" ? "animate-spin" : undefined} /> {busy === "sync" ? "Trayendo…" : agoLabel(c.last_sync_at)}
              </button>
            ) : null}
          </>
        ) : null}
        {a.pending > 0 ? (
          <Link href={adminHref.reconcile(a.id)} className="inline-flex h-[22px] items-center rounded-full bg-amber-500/15 px-2 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
            {a.pending} sin conciliar
          </Link>
        ) : a.hasStatement ? (
          <span className="inline-flex h-[22px] items-center rounded-full bg-emerald-500/10 px-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Conciliada</span>
        ) : null}
      </div>
      {broken ? <p className="text-[11.5px] leading-snug text-amber-800 dark:text-amber-300">{c?.last_sync_error ?? "Dejó de sincronizar."}</p> : null}
      {!broken && c?.onlyIncome ? (
        <p className="text-[11.5px] leading-snug text-muted-foreground" title={c.onlyIncome}>
          Sólo entran los cobros: Mercado Pago no entregó el reporte con los retiros y los pagos. Se vuelve a pedir solo.
        </p>
      ) : !broken && c?.reportWaiting ? (
        <p className="text-[11.5px] leading-snug text-muted-foreground">Trayendo las salidas (retiros, pagos e impuestos): {c.reportWaiting}</p>
      ) : null}
    </li>
  );
}

/** Las cuentas de Caja, agrupadas por de quién son. Lo primero que se ve: cuánta plata está a nombre de la sociedad. */
export function AccountsBoard({
  accounts,
  entities,
  mainCurrency,
  canEdit,
  isOwner,
  mpConfigured,
  flash,
}: {
  accounts: BoardAccount[];
  entities: BoardEntity[];
  mainCurrency: string;
  canEdit: boolean;
  isOwner: boolean;
  mpConfigured: boolean;
  flash: { ok: boolean; message: string } | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [connecting, setConnecting] = React.useState(false);

  // El aviso de la vuelta de Mercado Pago se muestra una vez y se limpia de la URL.
  const flashed = React.useRef(false);
  React.useEffect(() => {
    if (!flash || flashed.current) return;
    flashed.current = true;
    if (flash.ok) toast.success(flash.message, { description: "Estoy trayendo los movimientos del último mes: en un minuto aparecen para conciliar." });
    else toast.error(flash.message);
    router.replace(pathname, { scroll: false });
  }, [flash, pathname, router]);

  const groups = [
    ...entities.map((e) => ({ entity: e as BoardEntity | null, rows: accounts.filter((a) => a.entity_id === e.id) })),
    { entity: null as BoardEntity | null, rows: accounts.filter((a) => !a.entity_id || !entities.some((e) => e.id === a.entity_id)) },
  ].filter((g) => g.rows.length > 0);

  const totalOf = (rows: BoardAccount[]) => {
    const t: Record<string, number> = {};
    for (const a of rows) t[a.currency] = Math.round(((t[a.currency] ?? 0) + a.balance) * 100) / 100;
    return t;
  };
  const grand = totalOf(accounts);
  const positive = groups.map((g) => ({ g, v: Math.max(0, totalOf(g.rows)[mainCurrency] ?? 0) })).filter((x) => x.v > 0);
  const positiveTotal = positive.reduce((s, x) => s + x.v, 0);
  const company = groups.find((g) => g.entity?.kind === "sociedad");
  const companyShare = positiveTotal > 0 && company ? Math.round((Math.max(0, totalOf(company.rows)[mainCurrency] ?? 0) / positiveTotal) * 100) : null;

  const connectNew = async () => {
    if (!mpConfigured) return void toast.message("Mercado Pago todavía no está habilitado en el sistema.", { description: "Se habilita una sola vez. Mirá Ajustes → Mercado Pago." });
    setConnecting(true);
    try {
      const r = await connectMercadoPago(null);
      if (!r.ok) {
        toast.error(r.error);
        setConnecting(false);
        return;
      }
      window.location.assign(r.url);
    } catch (e) {
      setConnecting(false);
      toastActionFailure(e, "No se pudo iniciar la conexión");
    }
  };

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">
              La plata del negocio · {plural(accounts.length, "cuenta", "cuentas")}
              {groups.some((g) => g.entity) ? ` de ${plural(groups.filter((g) => g.entity).length, "titular", "titulares")}` : ""}
            </p>
            <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{money(grand[mainCurrency] ?? 0, mainCurrency)}</p>
            <p className="mt-1 flex flex-wrap gap-x-3 text-[12.5px] text-muted-foreground">
              {Object.entries(grand)
                .filter(([c, v]) => c !== mainCurrency && Math.abs(v) > 0.004)
                .map(([c, v]) => (
                  <span key={c} className="tabular-nums">
                    {money(v, c)}
                  </span>
                ))}
              {companyShare !== null ? (
                <span>
                  {companyShare} % a nombre de {company?.entity?.name}
                </span>
              ) : null}
            </p>
          </div>
          {isOwner ? (
            <Button type="button" onClick={connectNew} disabled={connecting} className="gap-2 bg-[#009ee3] text-white hover:bg-[#0089c7]">
              {connecting ? <Loader2 size={16} className="animate-spin" /> : <CircleDollarSign size={16} />} Conectar una cuenta de Mercado Pago
            </Button>
          ) : null}
        </div>
        {positiveTotal > 0 ? (
          <>
            <div className="mt-4 flex h-3 gap-[2px] overflow-hidden rounded-full bg-muted" role="img" aria-label="Reparto del saldo por titular">
              {positive.map(({ g, v }) => (
                <span key={g.entity?.id ?? "none"} style={{ flex: `${v} 1 0%`, backgroundColor: g.entity?.color ?? "#a1a1aa" }} className="min-w-[3px]" title={`${g.entity?.name ?? "Sin titular"}: ${money(v, mainCurrency)}`} />
              ))}
            </div>
            <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
              {positive.map(({ g, v }) => (
                <li key={g.entity?.id ?? "none"} className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ backgroundColor: g.entity?.color ?? "#a1a1aa" }} />
                  <span className="font-medium">{g.entity?.name ?? "Sin titular"}</span>
                  <span className="tabular-nums text-muted-foreground">{Math.round((v / positiveTotal) * 100)} %</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      {groups.map((g) => {
        const totals = totalOf(g.rows);
        const e = g.entity;
        return (
          <section key={e?.id ?? "none"} className="space-y-2.5">
            <header className="flex flex-wrap items-center justify-between gap-3 px-1">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full text-white" style={{ backgroundColor: e?.color ?? "#a1a1aa" }}>
                  {e?.kind === "sociedad" ? <Building2 size={16} /> : e ? <UserRound size={16} /> : <Wallet size={16} />}
                </span>
                <div className="min-w-0">
                  <h2 className="truncate text-[15px] font-semibold tracking-tight">{e?.name ?? "Sin titular"}</h2>
                  <p className="text-[11.5px] text-muted-foreground">
                    {e
                      ? [e.kind === "sociedad" ? "Sociedad" : "Persona", e.cuit ? `CUIT ${formatCuit(e.cuit)}` : null, e.tax_condition ? TAX_CONDITION_LABEL[e.tax_condition] : null].filter(Boolean).join(" · ")
                      : "Elegí de quién es cada una desde los tres puntitos"}
                  </p>
                </div>
              </div>
              <p className="flex flex-wrap gap-x-3 text-[14px] font-semibold tabular-nums">
                {Object.entries(totals)
                  .sort(([a], [b]) => (a === mainCurrency ? -1 : b === mainCurrency ? 1 : a.localeCompare(b)))
                  .map(([c, v]) => (
                    <span key={c}>{money(v, c)}</span>
                  ))}
              </p>
            </header>
            <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {g.rows.map((a) => (
                <AccountCard key={a.id} a={a} entities={entities} canEdit={canEdit} isOwner={isOwner} mpConfigured={mpConfigured} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
