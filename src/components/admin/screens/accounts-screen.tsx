// Pantalla de Administración. Recibe el contexto ya autorizado: el control de acceso vive en la página que la usa.
import { Landmark } from "lucide-react";
import { AccountsBoard, type BoardAccount } from "@/components/admin/accounts/accounts-board";
import { AdminHeader, EmptyNote } from "@/components/admin/ui";
import { can } from "@/lib/permissions";
import type { AdminMpConnection } from "@/lib/admin/types";
import type { AdminCtx } from "@/lib/admin/server/access";
import { loadAccounts, loadBalances, loadEntities } from "@/lib/admin/server/ledger";
import { mpConfigured } from "@/lib/admin/server/mp";

/** Mensajes fijos para la vuelta de Mercado Pago: lo que llega por la URL nunca se muestra tal cual. */
function flashFrom(sp: { mp?: string; mp_error?: string; nueva?: string }): { ok: boolean; message: string } | null {
  if (sp.mp === "ok") return { ok: true, message: sp.nueva ? "Cuenta de Mercado Pago conectada. Le creé una cuenta en Caja." : "Cuenta de Mercado Pago conectada." };
  if (typeof sp.mp_error === "string" && sp.mp_error) return { ok: false, message: sp.mp_error.replace(/[<>]/g, "").slice(0, 240) };
  return null;
}

export async function AccountsScreen({ ctx, sp }: { ctx: AdminCtx; sp: { mp?: string; mp_error?: string; nueva?: string } }) {
  const [accounts, balances, entities, conns, pending, anyLines] = await Promise.all([
    loadAccounts(ctx),
    loadBalances(ctx),
    loadEntities(ctx),
    ctx.admin.from("admin_mp_connections").select("id, account_id, nickname, status, last_sync_at, last_sync_error, last_sync_summary").eq("organization_id", ctx.orgId).neq("status", "desconectada"),
    ctx.admin.from("admin_statement_lines").select("account_id").eq("organization_id", ctx.orgId).eq("match_status", "pendiente").limit(5000),
    ctx.admin.from("admin_statement_lines").select("account_id").eq("organization_id", ctx.orgId).eq("match_status", "conciliado").limit(5000),
  ]);
  const connByAccount = new Map(((conns.data ?? []) as Array<Pick<AdminMpConnection, "id" | "account_id" | "nickname" | "status" | "last_sync_at" | "last_sync_error" | "last_sync_summary">>).filter((c) => c.account_id).map((c) => [c.account_id!, c]));
  const pendingBy = new Map<string, number>();
  for (const r of (pending.data ?? []) as Array<{ account_id: string }>) pendingBy.set(r.account_id, (pendingBy.get(r.account_id) ?? 0) + 1);
  const withStatement = new Set(((anyLines.data ?? []) as Array<{ account_id: string }>).map((r) => r.account_id));

  const board: BoardAccount[] = accounts.map((a) => {
    const c = connByAccount.get(a.id);
    return {
      id: a.id,
      name: a.name.trim(),
      type: a.type,
      currency: a.currency,
      balance: balances[a.id] ?? Number(a.opening_balance ?? 0),
      entity_id: a.entity_id ?? null,
      pending: pendingBy.get(a.id) ?? 0,
      hasStatement: withStatement.has(a.id) || pendingBy.has(a.id),
      connection: c
        ? {
            id: c.id,
            nickname: c.nickname,
            status: c.status,
            last_sync_at: c.last_sync_at,
            last_sync_error: c.last_sync_error,
            onlyIncome: c.last_sync_summary?.report === "sin_permiso" ? (c.last_sync_summary.report_error ?? "Mercado Pago no entregó el reporte.") : null,
          }
        : null,
    };
  });

  return (
    <div className="page-x page-y mx-auto max-w-[1600px] space-y-4 sm:space-y-5">
      <AdminHeader icon={Landmark} title="Cuentas" subtitle="Dónde está la plata y a nombre de quién: la sociedad y cada persona que cobra o paga por el negocio." />
      {accounts.length === 0 ? (
        <EmptyNote icon={Landmark} title="Todavía no hay cuentas">
          Las cuentas se crean en Caja. También podés conectar una cuenta de Mercado Pago y se crea sola.
        </EmptyNote>
      ) : null}
      <AccountsBoard
        accounts={board}
        entities={entities.filter((e) => e.active).map((e) => ({ id: e.id, name: e.name, kind: e.kind, color: e.color, cuit: e.cuit, tax_condition: e.tax_condition, is_primary: e.is_primary }))}
        mainCurrency={ctx.currency}
        canEdit={can(ctx.role, "administracion", "update")}
        isOwner={ctx.isOwner}
        mpConfigured={mpConfigured()}
        flash={flashFrom(sp)}
      />
    </div>
  );
}
