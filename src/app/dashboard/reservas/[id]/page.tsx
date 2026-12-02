import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, MapPin, User, Phone, Mail, Edit } from "lucide-react";
import { getBooking, listBookings } from "@/lib/actions/bookings";
import { listUnitsForBookingForm } from "@/lib/actions/units";
import { listAccounts, listMovementsForBooking, listLatestAuditByAccount } from "@/lib/actions/cash";
import { getCurrentOrg } from "@/lib/actions/org";
import { listChannelRequestsForOverlapCheck } from "@/lib/actions/channel-requests";
import { can, isAdminLevel } from "@/lib/permissions";
import { getGuestMessageTemplates } from "@/lib/email/booking-templates";
import { bookingMessageVariables } from "@/lib/email/booking-message";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { BookingFormDialog } from "@/components/bookings/booking-form-dialog";
import { BookingStatusMenu } from "@/components/bookings/booking-status-menu";
import { BookingActions } from "@/components/bookings/booking-actions";
import { BookingCleaningNoteButton } from "@/components/cleaning/booking-cleaning-note-button";
import { ExtensionHistory } from "@/components/bookings/extension-history";
import { QuickPayCard } from "@/components/bookings/quick-pay-card";
import { ExtraChargeDialog } from "@/components/bookings/extra-charge-dialog";
import { BookingPaymentsSection } from "@/components/bookings/booking-payments-section";
import { GuestMessageCard } from "@/components/bookings/guest-message-card";
import { GuestInstructionsCard } from "@/components/bookings/guest-instructions-card";
import { PaymentReportsCard } from "@/components/bookings/payment-reports-card";
import { BookingChannelStatus } from "@/components/bookings/booking-channel-status";
import { ChannelBlockPanel } from "@/components/bookings/channel-block-panel";
import { BOOKING_SOURCE_META } from "@/lib/constants";
import { formatDate, formatDateLong, formatMoney, formatNights } from "@/lib/format";
import {
  COMMISSION_ORIGIN_LABEL,
  computeBookingEconomics,
} from "@/lib/finance/booking-economics";
import type { Booking, Unit, Guest, BookingPayment, EffectiveCommission } from "@/lib/types/database";
import { LiveRefresh } from "@/components/realtime/live-refresh";

type BookingDetail = Booking & {
  unit: Unit;
  guest: Guest | null;
  payments: BookingPayment[];
  /** % vigente resuelto por getBooking (no el snapshot del alta). */
  commission_effective?: EffectiveCommission | null;
};

export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { organization, role } = await getCurrentOrg();
  const canViewMoney = can(role, "payments", "view");
  const canCreatePayment = can(role, "payments", "create");
  const canEditBooking = can(role, "bookings", "update");
  const [booking, units, accounts, movements] = await Promise.all([
    getBooking(id),
    listUnitsForBookingForm(),
    canViewMoney ? listAccounts() : Promise.resolve([]),
    canViewMoney ? listMovementsForBooking(id) : Promise.resolve([]),
  ]);
  if (!booking) notFound();
  const b = booking as unknown as BookingDetail;
  const [unitBookings, latestAuditByMovement, requestOverlaps, guestTemplates] = await Promise.all([
    listBookings({ unitId: b.unit_id }),
    canViewMoney
      ? listLatestAuditByAccount(
          "",
          movements.map((m) => m.id)
        )
      : Promise.resolve({}),
    // Solicitudes de OTA sin confirmar: advertencia blanda si se cambian las
    // fechas de esta reserva encima de una.
    listChannelRequestsForOverlapCheck().catch(() => []),
    getGuestMessageTemplates(organization.id),
  ]);
  const unitsForMovement = units.map((u) => ({ id: u.id, code: u.code, name: u.name }));
  // Mensajes al huésped (Configuración → Comunicaciones), completos con los
  // datos de esta reserva. Los links a editar sólo para quien entra ahí.
  const messageVars = bookingMessageVariables({
    booking: b,
    guest: b.guest,
    unit: b.unit,
    org: organization,
  });
  const comunicacionesHref = isAdminLevel(role) ? "/dashboard/configuracion/comunicaciones" : null;
  const instructivo = guestTemplates.booking_instructions;
  const src = BOOKING_SOURCE_META[b.source];
  const nights = formatNights(b.check_in_date, b.check_out_date);
  // Las reservas que llegan por iCal entran sin importe: mientras el total sea
  // 0, comisión y neto al propietario no son datos, son placeholders. Un
  // bloqueo, en cambio, vale $0 de verdad — ahí no falta nada por cargar.
  const sinPrecio = !b.is_block && Number(b.total_amount) <= 0;
  // Mensual es ciego a la limpieza y no lleva comisión de canal: la
  // liquidación prorratea la renta y Resultados hace lo mismo. Mostrar acá
  // "Limpieza" o "Se lleva Airbnb" prometía un neto que ninguna liquidación
  // produce.
  const esMensual = b.mode === "mensual";
  // Una sola cuenta para toda la tarjeta de plata (la misma que hace el
  // server y la liquidación): total = alojamiento + limpieza; el canal y la
  // comisión se descuentan, la limpieza queda en la administración.
  // El % NO sale de `b.commission_pct` (snapshot del alta, se queda viejo si
  // después cambia el de la unidad) sino del resuelto en vivo por getBooking:
  // el mismo que va a usar la liquidación.
  const comisionVigente = b.commission_effective ?? null;
  const econ = computeBookingEconomics({
    total: b.total_amount,
    cleaningFee: esMensual ? 0 : b.cleaning_fee,
    channelPct: esMensual ? 0 : b.channel_commission_pct,
    commissionPct: comisionVigente?.pct ?? b.commission_pct,
    commissionBase: organization.commission_base ?? undefined,
  });
  // Defaults por canal para el form (edición y "Cargar precio"); las reservas
  // de OTA entran sin pct y el form cae al de la org según el origen.
  const channelCommissionDefaults = organization.channel_commissions ?? {};
  const commissionBySource = organization.commission_by_source ?? {};
  const orgCommissionPct = organization.default_commission_pct;
  const commissionBase = organization.commission_base ?? undefined;

  return (
    <div className="page-x page-y max-w-5xl mx-auto space-y-4 sm:space-y-5 md:space-y-6">
      {/* Dos personas mirando la misma reserva ven lo mismo: un cobro, un
          cambio de estado o una cancelación aparecen sin recargar. La compuerta
          evita que un refresh borre un formulario a medio llenar. Los avisos
          de pago del huésped (`booking_payment_reports`) sólo con permiso de
          pagos: su RLS de lectura es de admin y recepción (067d). */}
      <LiveRefresh
        tables={[
          "bookings",
          "booking_payment_schedule",
          "cash_movements",
          ...(canViewMoney ? ["booking_payment_reports"] : []),
        ]}
        label="cambio"
        labelPlural="cambios"
      />
      <Link href="/dashboard/reservas" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft size={14} /> Volver
      </Link>

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Reserva</h1>
            {/* El estado se edita desde acá: es el único lugar donde se puede
                volver atrás (des-cancelar, deshacer un check-out de más). */}
            <BookingStatusMenu bookingId={b.id} status={b.status} canEdit={canEditBooking} />
            <Badge variant="outline" style={{ color: src.color, borderColor: src.color + "40" }}>
              {src.label}
            </Badge>
            {b.external_id && (
              <span className="text-xs text-muted-foreground font-mono">#{b.external_id}</span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">
            Creada el {formatDate(b.created_at, "dd 'de' MMM yyyy")}
          </p>
          {/* Una reserva cancelada dejaba de verse en el calendario sin decir
              por qué: el motivo se guardaba en la base y no se renderizaba en
              ninguna pantalla. Cuando la cancelación la propuso una OTA, ésta
              es la única explicación que el operador va a encontrar. */}
          {b.status === "cancelada" && (b.cancelled_reason || b.cancelled_at) && (
            <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
              <p className="font-medium text-destructive">Reserva cancelada</p>
              {b.cancelled_reason && <p className="mt-0.5">{b.cancelled_reason}</p>}
              {b.cancelled_at && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {formatDate(b.cancelled_at, "dd 'de' MMM yyyy 'a las' HH:mm")}
                  {b.cancelled_source === "system_legacy" &&
                    " · cancelación automática (mecanismo desactivado)"}
                  {b.cancelled_source === "channel_decision" && " · confirmada desde el PMS"}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          {/* Un bloqueo no se opera como una reserva: sin check-in / check-out.
              El panel de abajo tiene las acciones que sí aplican. */}
          {!b.is_block && (
            <BookingActions booking={b} role={role} canEditBooking={canEditBooking} canViewMoney={canViewMoney} />
          )}
          {canEditBooking && (
            <BookingFormDialog booking={b} units={units} accounts={accounts} existingBookings={unitBookings}
              channelRequests={requestOverlaps} channelCommissionDefaults={channelCommissionDefaults}
                        commissionBySource={commissionBySource}
                        orgCommissionPct={orgCommissionPct}
              commissionBase={commissionBase}>
              <Button variant="outline" className="gap-2 flex-1 sm:flex-none"><Edit size={14} /> Editar</Button>
            </BookingFormDialog>
          )}
        </div>
      </div>

      {b.is_block && (
        <ChannelBlockPanel
          booking={b}
          unitCode={b.unit.code}
          unitName={b.unit.name}
          variant="card"
        />
      )}

      <div className={canViewMoney ? "grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5 md:gap-6" : "grid grid-cols-1 gap-4 sm:gap-5 md:gap-6"}>
        <Card className={canViewMoney ? "p-4 sm:p-5 lg:col-span-2 space-y-4 sm:space-y-5" : "p-4 sm:p-5 space-y-4 sm:space-y-5"}>
          <div>
            <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Estadía</h2>
            <div className="mt-2 grid grid-cols-2 gap-4">
              <div>
                <div className="text-xs text-muted-foreground">Check-in</div>
                <div className="font-semibold mt-1">{formatDateLong(b.check_in_date)}</div>
                <div className="text-xs text-muted-foreground">{b.check_in_time}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Check-out</div>
                <div className="font-semibold mt-1">{formatDateLong(b.check_out_date)}</div>
                <div className="text-xs text-muted-foreground">{b.check_out_time}</div>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-3 text-sm">
              <Badge variant="secondary">{nights} {nights === 1 ? "noche" : "noches"}</Badge>
              <Badge variant="secondary">{b.guests_count} {b.guests_count === 1 ? "huésped" : "huéspedes"}</Badge>
            </div>
            {canEditBooking && !b.is_block && b.status !== "cancelada" && b.status !== "no_show" && (
              <div className="mt-3">
                <BookingCleaningNoteButton bookingId={b.id} />
              </div>
            )}
          </div>

          <Separator />

          <div>
            <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Unidad</h2>
            <Link href={`/dashboard/unidades/${b.unit.id}`} className="mt-2 flex items-start gap-3 hover:bg-accent/30 -m-2 p-2 rounded-lg transition-colors">
              <div className="size-12 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-bold font-mono text-xs">
                {b.unit.code.slice(0, 3)}
              </div>
              <div>
                <div className="font-semibold">{b.unit.name}</div>
                <div className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                  <MapPin size={11} /> {b.unit.address ?? b.unit.neighborhood ?? "—"}
                </div>
              </div>
            </Link>
          </div>

          <Separator />

          <div>
            <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Huésped</h2>
            {b.guest ? (
              <Link href={`/dashboard/huespedes/${b.guest.id}`} className="mt-2 flex items-start gap-3 hover:bg-accent/30 -m-2 p-2 rounded-lg transition-colors">
                <div className="size-10 rounded-full bg-primary/15 text-primary flex items-center justify-center">
                  <User size={16} />
                </div>
                <div className="flex-1">
                  <div className="font-semibold">{b.guest.full_name}</div>
                  <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground">
                    {b.guest.phone && <span className="flex items-center gap-1"><Phone size={10} /> {b.guest.phone}</span>}
                    {b.guest.email && <span className="flex items-center gap-1"><Mail size={10} /> {b.guest.email}</span>}
                  </div>
                </div>
              </Link>
            ) : (
              <p className="text-sm text-muted-foreground mt-2">Sin huésped asignado</p>
            )}
            {(b.source === "airbnb" || b.source === "booking") && (
              <div className="mt-3">
                <BookingChannelStatus
                  bookingId={b.id}
                  organizationId={b.organization_id}
                  hasGuest={Boolean(b.guest)}
                />
              </div>
            )}
          </div>

          {b.notes && (
            <>
              <Separator />
              <div>
                <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Notas</h2>
                <p className="text-sm mt-2 whitespace-pre-wrap">{b.notes}</p>
              </div>
            </>
          )}

          {b.internal_notes && (
            <>
              <Separator />
              <div>
                <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Notas internas</h2>
                <p className="text-sm mt-2 whitespace-pre-wrap text-amber-700 dark:text-amber-300">{b.internal_notes}</p>
              </div>
            </>
          )}

          <Separator />
          <ExtensionHistory bookingId={b.id} />
        </Card>

        {canViewMoney && (
        <Card className="p-4 sm:p-5 space-y-4 h-fit">
          <div>
            <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Pago</h2>
            <div className="mt-2 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Total (paga el huésped)</span>
                <span className="font-semibold">{formatMoney(b.total_amount, b.currency)}</span>
              </div>
              {/* El total ya trae la limpieza adentro; lo abrimos para que el
                  precio por noche no se lea inflado. */}
              {!sinPrecio && !esMensual && econ.cleaning > 0 && (
                <div className="pl-3 space-y-1 text-xs text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Alojamiento</span>
                    <span>{formatMoney(econ.lodging, b.currency)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Limpieza (incluida)</span>
                    <span>{formatMoney(econ.cleaning, b.currency)}</span>
                  </div>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">Cobrado</span>
                <span className="font-medium text-emerald-600 dark:text-emerald-400">{formatMoney(b.paid_amount, b.currency)}</span>
              </div>
              {b.total_amount > b.paid_amount && (
                <div className="flex justify-between text-amber-600 dark:text-amber-400">
                  <span>Saldo</span>
                  <span className="font-semibold">{formatMoney(b.total_amount - b.paid_amount, b.currency)}</span>
                </div>
              )}

              {/* Pago rápido — visible salvo que la reserva esté cancelada/no_show */}
              <div className="pt-1 space-y-2">
                <QuickPayCard
                  bookingId={b.id}
                  currency={b.currency}
                  totalAmount={Number(b.total_amount)}
                  paidAmount={Number(b.paid_amount)}
                  accounts={accounts}
                  disabled={b.status === "cancelada" || b.status === "no_show" || b.is_block}
                  loadPriceTrigger={
                    canEditBooking ? (
                      <BookingFormDialog
                        booking={b}
                        units={units}
                        accounts={accounts}
                        existingBookings={unitBookings}
                        channelRequests={requestOverlaps}
                        channelCommissionDefaults={channelCommissionDefaults}
                        commissionBySource={commissionBySource}
                        orgCommissionPct={orgCommissionPct}
                        commissionBase={commissionBase}
                      >
                        <Button size="sm">Cargar precio</Button>
                      </BookingFormDialog>
                    ) : undefined
                  }
                />
                {canCreatePayment && (
                  <ExtraChargeDialog
                    bookingId={b.id}
                    currency={b.currency}
                    accounts={accounts}
                    disabled={b.status === "cancelada" || b.status === "no_show"}
                  />
                )}
              </div>

              {/* Movimientos vinculados a esta reserva (incluye cuotas) */}
              <div className="pt-1">
                <BookingPaymentsSection
                  movements={movements}
                  accounts={accounts}
                  units={unitsForMovement}
                  latestAudit={latestAuditByMovement}
                />
              </div>

              <Separator />
              {/* Lo que se lleva la plataforma (Booking/Airbnb). Sólo aparece
                  si la reserva tiene % de canal: en directo no hay, y en
                  mensual no aplica. */}
              {!sinPrecio && !esMensual && econ.channelPct > 0 && (
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">
                    Se lleva {src.label} ({econ.channelPct}%)
                  </span>
                  <span>−{formatMoney(econ.channelCommission, b.currency)}</span>
                </div>
              )}
              <div className="flex justify-between text-xs">
                {/* El % es el vigente (el que va a usar la liquidación), no el
                    que quedó guardado el día que se creó la reserva. */}
                <span className="text-muted-foreground">Comisión de administración</span>
                <span>
                  {sinPrecio
                    ? "—"
                    : `−${formatMoney(econ.commission, b.currency)} (${econ.commissionPct}%)`}
                </span>
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground/80">
                {comisionVigente
                  ? `El ${econ.commissionPct}% ${COMMISSION_ORIGIN_LABEL[comisionVigente.origin]}.`
                  : "Referencia."}
                {!sinPrecio && !esMensual && econ.channelPct > 0 && (
                  econ.commissionBase === "gross"
                    ? " Se calcula sobre el total."
                    : ` Se calcula sobre el total menos lo que se lleva ${src.label}.`
                )}
                {esMensual && " En mensual se prorratea la renta por los días del mes."}
              </p>
              {!esMensual && (
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Limpieza (queda en la administración)</span>
                  <span>{sinPrecio ? "—" : `−${formatMoney(econ.cleaning, b.currency)}`}</span>
                </div>
              )}
              <Separator />
              <div className="flex justify-between font-semibold">
                <span>Neto al propietario</span>
                <span className="text-emerald-700 dark:text-emerald-300">
                  {sinPrecio ? "—" : formatMoney(econ.ownerNet, b.currency)}
                </span>
              </div>
              {/* Un "$0,00" acá se lee como un dato cierto: el propietario no
                  cobra nada. Sin precio cargado no hay número que mostrar. */}
              {sinPrecio && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  Se calcula cuando cargues el precio.
                </p>
              )}
            </div>
          </div>
        </Card>
        )}
      </div>

      <PaymentReportsCard bookingId={b.id} />

      {canViewMoney && (
        <Card className="p-4 sm:p-5">
          <GuestMessageCard
            bookingId={b.id}
            guestName={b.guest?.full_name ?? ""}
            unitTitle={b.unit.marketplace_title ?? b.unit.name}
            checkInIso={b.check_in_date}
            checkOutIso={b.check_out_date}
            guestsCount={b.guests_count}
            currency={b.currency}
            total={Number(b.total_amount)}
            initialDeposit={b.deposit_amount != null ? Number(b.deposit_amount) : null}
            paidAmount={Number(b.paid_amount ?? 0)}
            securityDeposit={b.security_deposit != null ? Number(b.security_deposit) : null}
            phone={b.guest?.phone ?? null}
            canEdit={canEditBooking}
            customTemplate={guestTemplates.booking_confirmed.custom ? guestTemplates.booking_confirmed.body : null}
            variables={messageVars}
            editHref={comunicacionesHref && `${comunicacionesHref}?abrir=booking_confirmed`}
            unitInfoHref={comunicacionesHref && `${comunicacionesHref}#deptos`}
          />
        </Card>
      )}

      {canEditBooking && instructivo.custom && !b.is_block && (
        <Card className="p-4 sm:p-5">
          <GuestInstructionsCard
            template={instructivo.body}
            variables={messageVars}
            phone={b.guest?.phone ?? null}
            editHref={comunicacionesHref && `${comunicacionesHref}?abrir=booking_instructions`}
            unitInfoHref={comunicacionesHref && `${comunicacionesHref}#deptos`}
          />
        </Card>
      )}
    </div>
  );
}
