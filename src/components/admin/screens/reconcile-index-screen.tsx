// Pantalla de Administración. Recibe el contexto ya autorizado: el control de acceso vive en la página que la usa.
import Link from "next/link";
import { ArrowLeftRight, CheckCircle2, ChevronRight, CircleDollarSign, FileUp } from "lucide-react";
import { AdminHeader, EmptyNote, MetaBadge, money } from "@/components/admin/ui";
import { ACCOUNT_TYPE_LABEL, MP_STATUS_META, agoLabel, plural } from "@/lib/admin/labels";
import { adminHref } from "@/lib/admin/nav";
import type { AdminMpConnection } from "@/lib/admin/types";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadAccounts, loadBalances, loadEntities } from "@/lib/admin/server/ledger";

export async function ReconcileIndexScreen({ ctx }: { ctx: AdminCtx }) {
  const [accounts, balances, entities, conns, pending, done] = await Promise.all([
    loadAccounts(ctx),
    loadBalances(ctx),
    loadEntities(ctx),
    ctx.admin.from("admin_mp_connections").select("id, account_id, nickname, status, last_sync_at, reported_balance, reported_balance_at").eq("organization_id", ctx.orgId).neq("status", "desconectada"),
    ctx.admin.from("admin_statement_lines").select("account_id").eq("organization_id", ctx.orgId).eq("match_status", "pendiente").limit(5000),
    ctx.admin.from("admin_statement_lines").select("account_id").eq("organization_id", ctx.orgId).neq("match_status", "pendiente").limit(5000),
  ]);
  const count = (rows: unknown) => {
    const m = new Map<string, number>();
    for (const r of (rows ?? []) as Array<{ account_id: string }>) m.set(r.account_id, (m.get(r.account_id) ?? 0) + 1);
    return m;
  };
  const pendingBy = count(pending.data);
  const doneBy = count(done.data);
  const connBy = new Map(((conns.data ?? []) as Array<Pick<AdminMpConnection, "id" | "account_id" | "nickname" | "status" | "last_sync_at" | "reported_balance" | "reported_balance_at">>).filter((c) => c.account_id).map((c) => [c.account_id!, c]));
  const entityName = new Map(entities.map((e) => [e.id, e.name]));

  const rows = accounts
    .map((a) => {
      const p = pendingBy.get(a.id) ?? 0;
      const d = doneBy.get(a.id) ?? 0;
      return { a, pending: p, done: d, conn: connBy.get(a.id) ?? null, started: p + d > 0 };
    })
    .sort((x, y) => y.pending - x.pending || Number(y.started) - Number(x.started) || x.a.name.localeCompare(y.a.name, "es"));
  const totalPending = rows.reduce((s, r) => s + r.pending, 0);
  const started = rows.filter((r) => r.started).length;

  return (
    <div className="page-x page-y mx-auto max-w-[1100px] space-y-4 sm:space-y-5">
      <AdminHeader
        icon={ArrowLeftRight}
        title="Conciliación"
        subtitle="Lo que dice cada cuenta contra lo que dice el sistema. Lo que coincide se cruza solo; lo que no, se resuelve acá."
      />
      {accounts.length === 0 ? (
        <EmptyNote icon={ArrowLeftRight} title="No hay cuentas para conciliar">
          Las cuentas se crean en Caja.
        </EmptyNote>
      ) : (
        <>
          <div className="rounded-2xl border bg-card p-4 sm:p-5">
            {started === 0 ? (
              <>
                <p className="text-[15px] font-semibold tracking-tight">Todavía no cargaste el extracto de ninguna cuenta</p>
                <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
                  Elegí una cuenta y subí sus movimientos (el CSV o Excel que te deja bajar el banco o la billetera). Las de Mercado Pago, una vez conectadas, se traen solas. Con eso se ve qué cobro o qué gasto falta cargar, y cuál está de más.
                </p>
              </>
            ) : totalPending === 0 ? (
              <p className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 size={18} /> Todo conciliado en {plural(started, "cuenta", "cuentas")}.
              </p>
            ) : (
              <>
                <p className="text-3xl font-semibold tracking-tight tabular-nums">{totalPending}</p>
                <p className="mt-0.5 text-[13px] text-muted-foreground">{totalPending === 1 ? "movimiento sin conciliar" : "movimientos sin conciliar"} en {plural(rows.filter((r) => r.pending > 0).length, "cuenta", "cuentas")}</p>
              </>
            )}
          </div>

          <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
            {rows.map(({ a, pending: p, done: d, conn, started: s }) => (
              <li key={a.id}>
                <Link href={adminHref.reconcile(a.id)} className="flex items-center gap-3 px-3.5 py-3 transition-colors hover:bg-muted/50 sm:px-4">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl" style={{ backgroundColor: conn ? "#009ee31a" : undefined }}>
                    {conn ? <CircleDollarSign size={18} className="text-[#009ee3]" /> : <FileUp size={18} className="text-muted-foreground" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold">{a.name.trim()}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted-foreground">
                      <span>
                        {ACCOUNT_TYPE_LABEL[a.type] ?? a.type} · {a.currency}
                        {a.entity_id && entityName.get(a.entity_id) ? ` · ${entityName.get(a.entity_id)}` : ""}
                      </span>
                      {conn ? <MetaBadge meta={{ ...MP_STATUS_META[conn.status], label: conn.status === "activa" ? `Se trae sola · ${agoLabel(conn.last_sync_at)}` : MP_STATUS_META[conn.status].label }} /> : null}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-[13.5px] font-semibold tabular-nums">{money(balances[a.id] ?? 0, a.currency)}</span>
                    {p > 0 ? (
                      <span className="text-[12px] font-semibold text-amber-700 dark:text-amber-300">{p} sin conciliar</span>
                    ) : s ? (
                      <span className="text-[12px] text-emerald-700 dark:text-emerald-400">Al día · {d}</span>
                    ) : (
                      <span className="text-[12px] text-muted-foreground">Sin extracto</span>
                    )}
                  </span>
                  <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
