// Pantalla de Administración. Recibe el contexto ya autorizado: el control de acceso vive en la página que la usa.
import Link from "next/link";
import { ScrollText, ShieldCheck } from "lucide-react";
import { AskTex } from "@/components/admin/ask-tex";
import { InvoicingActions } from "@/components/admin/invoicing/invoicing-actions";
import { MonthPicker } from "@/components/admin/month-picker";
import { AdminHeader, BarRow, EmptyNote, Panel, money } from "@/components/admin/ui";
import { can } from "@/lib/permissions";
import { formatCbteNumber } from "@/lib/admin/comprobantes";
import { formatCuit } from "@/lib/admin/cuit";
import { DOC_SOURCE_LABEL, TAX_CONDITION_LABEL, plural } from "@/lib/admin/labels";
import { adminHref } from "@/lib/admin/nav";
import { monthLabel, resolveMonth, shortDay } from "@/lib/admin/periods";
import type { AdminArcaCredential, AdminArcaPointOfSale } from "@/lib/admin/types";
import { isUuid, type AdminCtx } from "@/lib/admin/server/access";
import { loadInvoicing } from "@/lib/admin/server/invoicing";
import { loadEntities } from "@/lib/admin/server/ledger";
import { cn } from "@/lib/utils";

export async function InvoicingScreen({ ctx, sp }: { ctx: AdminCtx; sp: { mes?: string; titular?: string } }) {
  const currentMonth = ctx.today.slice(0, 7);
  const month = resolveMonth(sp.mes, ctx.today);
  const entities = (await loadEntities(ctx)).filter((e) => e.active);
  const entity = isUuid(sp.titular) ? (entities.find((e) => e.id === sp.titular) ?? null) : null;
  const [view, creds, pos] = await Promise.all([
    loadInvoicing(ctx, month, entity?.id ?? null),
    ctx.admin.from("admin_arca_credentials").select("id, entity_id, status, environment").eq("organization_id", ctx.orgId).eq("environment", "produccion"),
    ctx.admin.from("admin_arca_points_of_sale").select("entity_id, number, label, emission_type, last_sync_at, last_sync_error").eq("organization_id", ctx.orgId),
  ]);
  const credentials = (creds.data ?? []) as Array<Pick<AdminArcaCredential, "id" | "entity_id" | "status" | "environment">>;
  const ready = credentials.filter((c) => c.status === "lista");
  const credential = (entity ? ready.find((c) => c.entity_id === entity.id) : ready[0]) ?? null;
  const posLabel = new Map(((pos.data ?? []) as Array<Pick<AdminArcaPointOfSale, "entity_id" | "number" | "label">>).map((p) => [`${p.entity_id}|${p.number}`, p.label]));
  const cur = view.currency;
  const maxTrend = Math.max(1, ...view.trend.map((t) => t.total));
  const posTotal = view.byPointOfSale.reduce((s, p) => s + Math.max(0, p.total), 0);
  const ratio = view.collected > 0 ? Math.round((view.total / view.collected) * 100) : null;
  const href = (params: { mes?: string; titular?: string | null }) => adminHref.invoicing({ mes: (params.mes ?? month) === currentMonth ? undefined : (params.mes ?? month), titular: params.titular === undefined ? (entity?.id ?? undefined) : (params.titular ?? undefined) });

  return (
    <div className="page-x page-y mx-auto max-w-[1600px] space-y-4 sm:space-y-5">
      <AdminHeader
        icon={ScrollText}
        title="Facturación"
        subtitle="Lo que se facturó según ARCA, por punto de venta, contra lo que se cobró en Caja."
        actions={
          <>
            {ctx.organization.tex_enabled ? <AskTex prompt={`¿Cuánto facturamos en ${monthLabel(month)} y cómo se compara con lo cobrado?`}>Preguntale a Tex</AskTex> : null}
            <MonthPicker month={month} currentMonth={currentMonth} />
          </>
        }
      />

      {entities.length > 1 ? (
        <div className="flex gap-1 overflow-x-auto rounded-full border bg-card p-1 [scrollbar-width:none] sm:w-fit [&::-webkit-scrollbar]:hidden">
          {[{ id: null as string | null, name: "Todos" }, ...entities.map((e) => ({ id: e.id as string | null, name: e.name }))].map((e) => (
            <Link
              key={e.id ?? "all"}
              href={href({ titular: e.id })}
              scroll={false}
              className={cn("shrink-0 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors", (entity?.id ?? null) === e.id ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
            >
              {e.name}
            </Link>
          ))}
        </div>
      ) : null}

      {!view.hasAny ? (
        <EmptyNote
          icon={ScrollText}
          title="Todavía no hay comprobantes emitidos"
          action={
            can(ctx.role, "administracion", "create") ? (
              <div className="flex flex-wrap justify-center gap-2">
                <InvoicingActions entities={entities.map((e) => ({ id: e.id, name: e.name, hasCuit: Boolean(e.cuit) }))} credentialId={credential?.id ?? null} defaultEntityId={entity?.id ?? null} />
              </div>
            ) : undefined
          }
        >
          Hay dos formas de traerlos. <strong className="text-foreground">Importar «Mis Comprobantes»</strong> sirve siempre, se facture con lo que se facture.{" "}
          <strong className="text-foreground">Conectar ARCA</strong> (en{" "}
          <Link href={adminHref.settings("arca")} className="underline underline-offset-2">
            Ajustes
          </Link>
          ) los trae solos, pero sólo los de un punto de venta de web services, y además deja verificar las facturas de proveedores.
        </EmptyNote>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
            <Panel bodyClassName="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                <div>
                  <p className="text-[12px] font-medium uppercase tracking-wider text-muted-foreground">
                    Facturado · {monthLabel(month)}
                    {entity ? ` · ${entity.name}` : ""}
                  </p>
                  <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">{money(view.total, cur)}</p>
                  <p className="mt-1.5 text-[12.5px] text-muted-foreground">
                    {plural(view.count, "comprobante", "comprobantes")}
                    {view.creditNotes ? ` · ${plural(view.creditNotes, "nota de crédito", "notas de crédito")} (ya restadas)` : ""}
                    {view.otherCurrencies.map((o) => ` · ${money(o.total, o.currency)}`).join("")}
                  </p>
                </div>
                <div className="flex h-20 items-end gap-1" role="img" aria-label={`Facturado en los últimos doce meses: ${view.trend.map((t) => `${monthLabel(t.month, { short: true })} ${money(t.total, cur)}`).join(", ")}`}>
                  {view.trend.map((t) => (
                    <Link key={t.month} href={href({ mes: t.month })} scroll={false} title={`${monthLabel(t.month, { capitalize: true })}: ${money(t.total, cur)}`} className="group flex w-4 flex-col items-center gap-1 sm:w-5">
                      <span className={cn("w-full rounded-t transition-colors", t.month === month ? "bg-indigo-600" : "bg-indigo-600/20 group-hover:bg-indigo-600/40")} style={{ height: `${Math.max(2, Math.round((Math.max(0, t.total) / maxTrend) * 56))}px` }} />
                      <span className={cn("text-[9px] uppercase", t.month === month ? "font-semibold text-foreground" : "text-muted-foreground")}>{monthLabel(t.month, { short: true }).slice(0, 1)}</span>
                    </Link>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-muted/50 p-3">
                  <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Últimos 12 meses</p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums">{money(view.last12, cur)}</p>
                  <p className="text-[11.5px] leading-snug text-muted-foreground">{entity?.tax_condition === "monotributo" ? "Lo que mira ARCA para la categoría del monotributo." : "Acumulado de los doce meses que terminan en este."}</p>
                </div>
                <div className="rounded-xl bg-muted/50 p-3">
                  <p className="text-[11.5px] font-medium uppercase tracking-wider text-muted-foreground">Cobrado en Caja este mes</p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums">{money(view.collected, cur)}</p>
                  <p className="text-[11.5px] leading-snug text-muted-foreground">
                    {ratio === null ? "Sin cobros en Caja para comparar." : `Se facturó el ${ratio} % de lo cobrado${entity ? ` en las cuentas de ${entity.name}` : ""}.`}
                  </p>
                </div>
              </div>
            </Panel>

            <div className="space-y-4">
              <Panel title="Por punto de venta" hint={`Facturado en ${monthLabel(month)}.`}>
                {view.byPointOfSale.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">Sin comprobantes este mes.</p>
                ) : (
                  <div className="space-y-1">
                    {view.byPointOfSale.map((p, i) => {
                      const label = entity ? posLabel.get(`${entity.id}|${p.pointOfSale}`) : null;
                      return (
                        <BarRow
                          key={p.pointOfSale}
                          label={`Punto de venta ${String(p.pointOfSale).padStart(5, "0")}${label ? ` · ${label}` : ""}`}
                          hint={`${plural(p.count, "comprobante", "comprobantes")}${p.credits ? ` · ${p.credits} NC` : ""}`}
                          value={money(p.total, cur)}
                          share={posTotal > 0 ? (Math.max(0, p.total) / posTotal) * 100 : 0}
                          color={["#4f46e5", "#0ea5e9", "#14b8a6", "#f59e0b", "#ec4899"][i % 5]}
                        />
                      );
                    })}
                  </div>
                )}
              </Panel>
              <Panel title="De dónde salen estos datos">
                <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                  {credential ? "ARCA está conectado: lo emitido por web service se trae solo cada noche." : "Se cargan importando «Mis Comprobantes»."} Si facturás con «Comprobantes en línea» o el Facturador del celular, ARCA no deja leerlos por web service: importá «Mis Comprobantes» cuando quieras ponerte al día.
                </p>
                {can(ctx.role, "administracion", "create") ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <InvoicingActions entities={entities.map((e) => ({ id: e.id, name: e.name, hasCuit: Boolean(e.cuit) }))} credentialId={credential?.id ?? null} defaultEntityId={entity?.id ?? null} />
                  </div>
                ) : null}
              </Panel>
            </div>
          </div>

          <Panel title={`Comprobantes de ${monthLabel(month)}`} bodyClassName="p-0 sm:p-0">
            {view.rows.length === 0 ? (
              <p className="px-5 pb-5 text-[13px] text-muted-foreground">No hay comprobantes emitidos en este mes.</p>
            ) : (
              <ul className="divide-y">
                {view.rows.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
                    <span className="w-10 shrink-0 text-center text-[11.5px] leading-tight text-muted-foreground tabular-nums">{shortDay(d.issue_date, ctx.today)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium">{d.receiver_name ?? (d.receiver_doc ? (d.receiver_doc.length === 11 ? formatCuit(d.receiver_doc) : `Doc. ${d.receiver_doc}`) : "Consumidor final")}</span>
                      <span className="block truncate text-[11.5px] text-muted-foreground tabular-nums">
                        {d.label} {formatCbteNumber(d.point_of_sale, d.number)} · {DOC_SOURCE_LABEL[d.source]}
                      </span>
                    </span>
                    {d.cae ? <ShieldCheck size={14} className="shrink-0 text-emerald-600" aria-label="Con CAE" /> : null}
                    <span className={cn("w-28 shrink-0 text-right text-[13.5px] font-semibold tabular-nums", d.signed < 0 && "text-rose-600 dark:text-rose-400")}>
                      {d.signed < 0 ? "− " : ""}
                      {money(d.total, d.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {entity?.tax_condition ? <p className="px-1 text-[12px] text-muted-foreground">{entity.name}: {TAX_CONDITION_LABEL[entity.tax_condition]}.</p> : null}
        </>
      )}
    </div>
  );
}
