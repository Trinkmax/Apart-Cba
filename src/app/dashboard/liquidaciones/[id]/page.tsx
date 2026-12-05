import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { Archive, ArrowLeft, Coins, PencilLine } from "lucide-react";
import {
  getSettlement,
  listSettlementAudit,
  listSettlementSiblings,
  listSettlementMergedSiblings,
  listOwnerUnits,
  suggestSettlementPeriodCycle,
  getSettlementUndoState,
  listSettlementBookingDrift,
} from "@/lib/actions/settlements";
import { getCurrentOrg, getOrganizationBranding } from "@/lib/actions/org";
import { listAccounts } from "@/lib/actions/cash";
import { can } from "@/lib/permissions";
import { formatMoney } from "@/lib/format";
import {
  hasUnitPeriods,
  SETTLEMENT_STATUS_META,
} from "@/lib/settlements/labels";
import { settlementNotesOn } from "@/lib/settlements/notes";
import { loadSettlementNotes } from "@/lib/settlements/notes-server";
import {
  SettlementDetailNote,
  SettlementNotesProvider,
} from "@/components/settlements/settlement-note";
import { SettlementStatement } from "@/components/settlements/settlement-statement";
import { EditableSettlementStatement } from "@/components/settlements/editable-settlement-statement";
import { SettlementActions } from "@/components/settlements/settlement-actions";
import {
  buildStatementModel,
  statementInputFromRecord,
} from "@/lib/settlements/statement-model";
import type {
  OwnerSettlement,
  Owner,
  SettlementLine,
} from "@/lib/types/database";

type DetailLine = SettlementLine & {
  unit: { id: string; code: string; name: string } | null;
};
type SettlementDetail = OwnerSettlement & {
  owner: Owner;
  lines: DetailLine[];
};

export default async function SettlementDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { role, organization } = await getCurrentOrg();
  if (!can(role, "settlements", "view")) redirect("/dashboard");

  const settlement = (await getSettlement(
    id,
  )) as unknown as SettlementDetail | null;
  if (!settlement) notFound();

  const [
    branding,
    accounts,
    audit,
    siblings,
    mergedSiblings,
    ownerUnits,
    periodSuggestion,
    undoState,
    drift,
    notes,
  ] = await Promise.all([
    getOrganizationBranding(),
    listAccounts(),
    listSettlementAudit(id),
    listSettlementSiblings(id),
    listSettlementMergedSiblings(id),
    listOwnerUnits(settlement.owner_id),
    // Sólo tiene sentido ofrecer "seguir el ciclo" si todavía no se cargó
    // (ni para todo el documento ni por departamento).
    settlement.period_index == null && !hasUnitPeriods(settlement.unit_periods)
      ? suggestSettlementPeriodCycle(id)
      : Promise.resolve(null),
    getSettlementUndoState(id),
    // Reservas que cambiaron después de armar su fila (vacío si no puede editar).
    listSettlementBookingDrift(id),
    settlementNotesOn(organization, role) && settlement.status !== "anulada"
      ? loadSettlementNotes(organization, id)
      : null,
  ]);

  const canCreate = can(role, "settlements", "create");
  const canUpdate = can(role, "settlements", "update");
  const paid =
    settlement.status === "pagada" || !!settlement.paid_movement_id;

  const statementInput = statementInputFromRecord(settlement);

  const model = buildStatementModel(statementInput);

  return (
    <SettlementNotesProvider notes={notes}>
    <div className="page-x page-y max-w-5xl mx-auto space-y-4 sm:space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Link
          href="/dashboard/liquidaciones"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={14} /> Liquidaciones
        </Link>
        <SettlementDetailNote
          settlementId={settlement.id}
          ownerName={settlement.owner.full_name}
        />
      </div>

      <SettlementActions
        settlement={{
          id: settlement.id,
          status: settlement.status,
          owner_id: settlement.owner_id,
          period_year: settlement.period_year,
          period_month: settlement.period_month,
          currency: settlement.currency,
          public_token: settlement.public_token,
          owner_email: settlement.owner.email,
          net_payable: Number(settlement.net_payable),
          origin: settlement.origin ?? "auto",
        }}
        statementInput={statementInput}
        branding={branding}
        accounts={accounts}
        periodLabel={model.periodFullLabel}
        canCreate={canCreate}
        canUpdate={canUpdate}
      />

      {mergedSiblings.length > 0 &&
        (() => {
          // Si los siblings absorbidos vienen de monedas distintas a la base,
          // sus líneas (is_manual=true) heredan la currency original — y si
          // esos importes en realidad eran ARS tipeados en una liquidación
          // pre-027 USD, al aplicar TC se multiplican al pedo (ver fix de
          // mayo 2026 sobre LIQ Rodrigo Fernández). Avisamos al usuario para
          // que revise línea por línea y, si hace falta, cambie la moneda
          // desde el editor de reserva / cargo.
          const foreignMerged = mergedSiblings.filter(
            (s) => s.currency !== settlement.currency,
          );
          const hasForeignLines = model.foreignCurrencies.length > 0;
          const showWarning = foreignMerged.length > 0 && hasForeignLines;
          return (
            <div
              className={
                showWarning
                  ? "rounded-lg border bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 px-4 py-3"
                  : "rounded-lg border bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 px-4 py-3"
              }
            >
              <div
                className={
                  showWarning
                    ? "text-xs text-amber-900 dark:text-amber-200 mb-2 flex items-start gap-1.5"
                    : "text-xs text-emerald-900 dark:text-emerald-200 mb-2 flex items-center gap-1.5"
                }
              >
                <Archive size={14} className="shrink-0 mt-px" />
                <span>
                  Esta liquidación <strong>absorbió</strong>{" "}
                  {mergedSiblings.length === 1
                    ? "una liquidación"
                    : `${mergedSiblings.length} liquidaciones`}{" "}
                  previa
                  {mergedSiblings.length === 1 ? "" : "s"} al regenerar
                  {". "}
                  Sus reservas están integradas acá (con conversión por TC si
                  corresponde). Las originales quedaron archivadas para
                  auditoría:
                </span>
              </div>
              {showWarning && (
                <p className="text-[11px] text-amber-800 dark:text-amber-200 mb-2 ml-5">
                  <strong>Revisá línea por línea:</strong> los importes
                  heredados llegaron marcados en {foreignMerged
                    .map((s) => s.currency)
                    .join(", ")}{" "}
                  y al sumar al total se multiplican por el TC del documento.
                  Si en realidad esos pagos estaban en {settlement.currency},
                  editá cada reserva/cargo y cambiá la moneda a{" "}
                  {settlement.currency} para que no se conviertan dos veces.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {mergedSiblings.map((sib) => (
                  <Link
                    key={sib.id}
                    href={`/dashboard/liquidaciones/${sib.id}`}
                    className={
                      showWarning
                        ? "inline-flex items-center gap-2 rounded-md border border-amber-200 dark:border-amber-900 bg-card px-3 py-1.5 text-sm hover:bg-accent/40 transition-colors"
                        : "inline-flex items-center gap-2 rounded-md border border-emerald-200 dark:border-emerald-900 bg-card px-3 py-1.5 text-sm hover:bg-accent/40 transition-colors"
                    }
                  >
                    <span className="font-mono text-xs text-muted-foreground">
                      {sib.currency}
                    </span>
                    <span className="font-semibold tabular-nums">
                      {formatMoney(sib.net_payable, sib.currency)}
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      archivada
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          );
        })()}

      {siblings.length > 0 && (
        <div className="rounded-lg border bg-muted/40 px-4 py-3">
          <div className="text-xs text-muted-foreground mb-2 flex items-center gap-1.5">
            <Coins size={14} className="shrink-0" />
            Este propietario también tiene liquidaciones en otras monedas en
            este período (las monedas no se suman entre sí):
          </div>
          <div className="flex flex-wrap gap-2">
            {siblings.map((sib) => {
              const meta =
                SETTLEMENT_STATUS_META[
                  sib.status as keyof typeof SETTLEMENT_STATUS_META
                ] ?? { label: sib.status, color: "#64748b" };
              return (
                <Link
                  key={sib.id}
                  href={`/dashboard/liquidaciones/${sib.id}`}
                  className="inline-flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-sm hover:bg-accent/40 transition-colors"
                >
                  <span className="font-mono text-xs text-muted-foreground">
                    {sib.currency}
                  </span>
                  <span className="font-semibold tabular-nums">
                    {formatMoney(sib.net_payable, sib.currency)}
                  </span>
                  <span
                    className="inline-flex items-center gap-1 text-[11px]"
                    style={{ color: meta.color }}
                  >
                    <span
                      className="size-1.5 rounded-full"
                      style={{ backgroundColor: meta.color }}
                    />
                    {meta.label}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      {settlement.origin === "manual" && settlement.status !== "anulada" && (
        // Migración 073: se armó en blanco. Sin este aviso, el que la abre
        // después busca «Regenerar» y no entiende por qué no está.
        <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
          <PencilLine size={14} className="mt-px shrink-0 text-foreground/70" />
          <span>
            <span className="font-medium text-foreground">Armada a mano.</span>{" "}
            Se carga con «Agregar reserva» y «Agregar cargo» y no se regenera
            con las reservas del sistema, así lo cargado nunca se duplica. Al
            registrar el pago impacta en Caja como cualquier otra.
          </span>
        </div>
      )}

      {canUpdate ? (
        <EditableSettlementStatement
          model={model}
          settlementId={settlement.id}
          currency={settlement.currency}
          status={settlement.status}
          paid={paid}
          units={ownerUnits}
          audit={audit}
          periodSuggestion={periodSuggestion}
          undoState={undoState}
          drift={Object.fromEntries(drift.map((d) => [d.ref_id, d.reasons]))}
          commissionBase={organization.commission_base ?? "gross"}
        />
      ) : (
        <SettlementStatement model={model} />
      )}
    </div>
    </SettlementNotesProvider>
  );
}
