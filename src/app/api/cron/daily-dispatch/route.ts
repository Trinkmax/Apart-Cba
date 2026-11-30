import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { generatePaymentReminders } from "@/lib/actions/notifications";
import { dispatchEvent } from "@/lib/crm/workflows/dispatcher";
import { DEFAULT_ORG_TIMEZONE, addDaysYmd, todayYmdInTz } from "@/lib/dates";
import { CHECKOUT_BOOKING_STATUSES } from "@/lib/cleaning/cleanliness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // 5 min para correr todos los jobs

/**
 * Cron diario consolidado (Vercel Hobby permite 2 crons; libera 1 slot vs tener 3 separados).
 *
 * Corre diariamente (ver vercel.json):
 *   1. Sync iCal feeds (lo que hace /api/cron/sync-ical)
 *   2. Generar payment reminders (lo que hace /api/cron/payment-reminders)
 *   3. Workflow scheduler — workflows con cron_expression "daily" lo dispara
 *   4. Reset mensual de quota AI (sólo el 1° del mes)
 *   5. Templates polling — refresh status de templates pending
 */

export async function GET(req: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  const startedAt = Date.now();
  const results: Record<string, unknown> = {};
  const admin = createAdminClient();

  // 1. Sync iCal LEGACY — solo si Canales de venta v2 no está activo.
  //    Con channel_links activos, el dispatcher de pg_cron (cada minuto) es el
  //    único pipeline; correr ambos duplicaría el trabajo.
  try {
    const { count: activeLinks } = await admin
      .from("channel_links")
      .select("id", { count: "exact", head: true })
      .eq("status", "active");
    if ((activeLinks ?? 0) > 0) {
      results.ical = { skipped: "channels_v2_active", active_links: activeLinks };
    } else {
      const { syncAllFeedsCron } = await import("@/lib/ical/sync");
      results.ical = await syncAllFeedsCron(admin, "cron");
    }
  } catch (err) {
    results.ical = { error: (err as Error).message };
  }

  // 2. Payment reminders
  try {
    const rem = await generatePaymentReminders(5);
    results.payment_reminders = { orgs_scanned: rem.length };
  } catch (err) {
    results.payment_reminders = { error: (err as Error).message };
  }

  // 3. Workflow scheduler — daily schedules
  try {
    const { data: dailySchedules } = await admin
      .from("crm_workflow_schedules")
      .select("id,workflow_id,organization_id,cron_expression")
      .eq("active", true)
      .like("cron_expression", "0 % * * *"); // schedules tipo daily
    let fired = 0;
    for (const sch of dailySchedules ?? []) {
      await dispatchEvent({
        organizationId: sch.organization_id,
        eventType: "scheduled.tick",
        payload: { schedule_id: sch.id, workflow_id: sch.workflow_id, daily: true },
      });
      const next = new Date();
      next.setUTCDate(next.getUTCDate() + 1);
      await admin
        .from("crm_workflow_schedules")
        .update({ next_run_at: next.toISOString(), last_run_at: new Date().toISOString() })
        .eq("id", sch.id);
      fired += 1;
    }
    results.workflow_daily = { fired };
  } catch (err) {
    results.workflow_daily = { error: (err as Error).message };
  }

  // 4. Reset mensual quota AI (idempotente: la función ya valida period_started)
  try {
    const admin = createAdminClient();
    const { data: resetCount } = await admin.rpc("crm_reset_monthly_ai_quota");
    results.ai_quota_reset = { count: resetCount };
  } catch (err) {
    results.ai_quota_reset = { error: (err as Error).message };
  }

  // 4.5 Detectar check-ins / check-outs / recordatorios y publicar eventos CRM
  try {
    const admin = createAdminClient();
    // "Hoy"/"mañana" en la timezone de la operación, NO en UTC: entre las
    // 21:00 y las 24:00 de Argentina el día UTC ya es el siguiente y todos
    // los eventos/limpiezas se correrían un día.
    const today = todayYmdInTz(DEFAULT_ORG_TIMEZONE);
    const tomorrow = addDaysYmd(today, 1);

    const { data: checkinsToday } = await admin
      .from("bookings")
      .select("id,organization_id,unit_id,guest_id,status,check_in_date")
      .eq("check_in_date", today)
      .eq("is_block", false)
      .in("status", ["confirmada", "check_in"]);

    const { data: checkoutsToday } = await admin
      .from("bookings")
      .select("id,organization_id,unit_id,guest_id,status,check_out_date")
      .eq("check_out_date", today)
      .eq("is_block", false)
      .in("status", ["check_in", "check_out"]);

    const { data: checkinsTomorrow } = await admin
      .from("bookings")
      .select("id,organization_id,unit_id,guest_id,status,check_in_date")
      .eq("check_in_date", tomorrow)
      .eq("is_block", false)
      .eq("status", "confirmada");

    const { data: checkoutsTomorrow } = await admin
      .from("bookings")
      .select(
        "id,organization_id,unit_id,guest_id,status,check_out_date,check_out_time, unit:units(code,name), guest:guests(full_name)"
      )
      .eq("check_out_date", tomorrow)
      .eq("is_block", false)
      .in("status", ["confirmada", "check_in"]);

    let crmEventsPublished = 0;
    for (const b of checkinsToday ?? []) {
      await dispatchEvent({
        organizationId: b.organization_id,
        eventType: "booking.checkin_today",
        payload: { booking_id: b.id, unit_id: b.unit_id, guest_id: b.guest_id },
        refType: "booking",
        refId: b.id,
      });
      crmEventsPublished += 1;
    }
    for (const b of checkoutsToday ?? []) {
      await dispatchEvent({
        organizationId: b.organization_id,
        eventType: "booking.checkout_today",
        payload: { booking_id: b.id, unit_id: b.unit_id, guest_id: b.guest_id },
        refType: "booking",
        refId: b.id,
      });
      crmEventsPublished += 1;
    }
    for (const b of checkinsTomorrow ?? []) {
      await dispatchEvent({
        organizationId: b.organization_id,
        eventType: "booking.checkin_tomorrow",
        payload: { booking_id: b.id, unit_id: b.unit_id, guest_id: b.guest_id },
        refType: "booking",
        refId: b.id,
      });
      crmEventsPublished += 1;
    }

    // Check-outs de mañana: publicamos evento CRM, generamos cleaning task
    // (idempotente vía ensureCleaningTasksForCheckouts) y dejamos un task_reminder
    // in-app para que el equipo de limpieza los vea apenas abre el dashboard.
    const checkoutsTomorrowList = (checkoutsTomorrow ?? []) as unknown as Array<{
      id: string;
      organization_id: string;
      unit_id: string;
      guest_id: string | null;
      check_out_date: string;
      check_out_time: string | null;
      unit: { code: string; name: string } | null;
      guest: { full_name: string } | null;
    }>;

    for (const b of checkoutsTomorrowList) {
      await dispatchEvent({
        organizationId: b.organization_id,
        eventType: "booking.checkout_tomorrow",
        payload: { booking_id: b.id, unit_id: b.unit_id, guest_id: b.guest_id },
        refType: "booking",
        refId: b.id,
      });
      crmEventsPublished += 1;
    }

    // Auto-crear cleaning tasks para los check-outs de HOY y de MAÑANA
    // (idempotente). "Hoy" cubre las reservas que entraron después del cron
    // de anoche (iCal, inbound email, carga manual) — antes quedaban sin
    // tarea de limpieza para siempre.
    let cleaningTasksCreated = 0;
    let checkoutNotifications = 0;

    const { data: checkoutOrgRows } = await admin
      .from("bookings")
      .select("organization_id, check_out_date")
      .in("check_out_date", [today, tomorrow])
      .eq("is_block", false)
      .in("status", [...CHECKOUT_BOOKING_STATUSES]);

    const orgDates = new Map<string, Set<string>>();
    for (const r of (checkoutOrgRows ?? []) as Array<{
      organization_id: string;
      check_out_date: string;
    }>) {
      if (!orgDates.has(r.organization_id)) orgDates.set(r.organization_id, new Set());
      orgDates.get(r.organization_id)!.add(r.check_out_date);
    }

    if (orgDates.size > 0) {
      const { ensureCleaningTasksForCheckouts } = await import(
        "@/lib/actions/cleaning"
      );
      const { notifyOrg } = await import("@/lib/actions/notifications");

      const createdAll: Array<{
        org_id: string;
        date: string;
        cleaning_task_id: string;
        unit_id: string;
        booking_out_id: string;
      }> = [];

      for (const [orgId, dates] of orgDates.entries()) {
        for (const date of dates) {
          try {
            const created = await ensureCleaningTasksForCheckouts(orgId, date, null);
            cleaningTasksCreated += created.length;
            for (const c of created) {
              createdAll.push({ org_id: orgId, date, ...c });
            }
          } catch (err) {
            console.warn(
              "[cron/daily-dispatch] auto-cleaning falló",
              orgId,
              date,
              (err as Error).message
            );
          }
        }
      }

      // Metadata (unidad / huésped / hora) en un solo batch para las notificaciones.
      if (createdAll.length > 0) {
        const { data: bkRows } = await admin
          .from("bookings")
          .select(
            "id, check_out_time, unit:units(code,name), guest:guests(full_name)"
          )
          .in("id", createdAll.map((c) => c.booking_out_id));
        const bkById = new Map(
          ((bkRows ?? []) as unknown as Array<{
            id: string;
            check_out_time: string | null;
            unit: { code: string; name: string } | null;
            guest: { full_name: string } | null;
          }>).map((b) => [b.id, b])
        );

        for (const c of createdAll) {
          try {
            const bk = bkById.get(c.booking_out_id);
            const unitLabel = bk?.unit ? `${bk.unit.code} · ${bk.unit.name}` : "Unidad";
            const guestLabel = bk?.guest?.full_name ? ` · ${bk.guest.full_name}` : "";
            const checkoutTime = bk?.check_out_time
              ? bk.check_out_time.slice(0, 5)
              : "11:00";
            const dayLabel = c.date === today ? "hoy" : "mañana";
            await notifyOrg(c.org_id, {
              type: "task_reminder",
              severity: "info",
              title: `Limpieza programada · ${unitLabel}`,
              body: `Check-out ${dayLabel} ${checkoutTime}${guestLabel}. Tarea de limpieza creada automáticamente.`,
              ref_type: "cleaning_task",
              ref_id: c.cleaning_task_id,
              action_url: `/dashboard/limpieza`,
              dedup_key: `cleaning_auto:${c.unit_id}:${c.date}`,
            });
            checkoutNotifications += 1;
          } catch (err) {
            console.warn(
              "[cron/daily-dispatch] notificación de limpieza falló",
              c.cleaning_task_id,
              (err as Error).message
            );
          }
        }
      }
    }

    results.crm_pms_events = {
      published: crmEventsPublished,
      checkouts_tomorrow: checkoutsTomorrowList.length,
      cleaning_tasks_created: cleaningTasksCreated,
      notifications_created: checkoutNotifications,
    };
  } catch (err) {
    results.crm_pms_events = { error: (err as Error).message };
  }

  // 5. Refresh templates pending
  try {
    const admin = createAdminClient();
    const { data: pendingTemplates } = await admin
      .from("crm_whatsapp_templates")
      .select("id,channel_id,meta_template_id")
      .eq("meta_status", "pending")
      .not("meta_template_id", "is", null)
      .limit(20);

    let refreshed = 0;
    for (const tpl of pendingTemplates ?? []) {
      try {
        const { getProviderForChannel } = await import("@/lib/crm/providers/factory");
        const provider = await getProviderForChannel(tpl.channel_id);
        const status = await provider.getTemplateStatus(tpl.meta_template_id!);
        const newStatus = status.status.toLowerCase();
        const update: Record<string, unknown> = { meta_status: newStatus, last_polled_at: new Date().toISOString() };
        if (newStatus === "approved") update.approved_at = new Date().toISOString();
        if (newStatus === "rejected") update.meta_rejection_reason = status.rejectionReason;
        await admin.from("crm_whatsapp_templates").update(update).eq("id", tpl.id);
        refreshed += 1;
      } catch {
        // continue
      }
    }
    results.templates_refreshed = { count: refreshed };
  } catch (err) {
    results.templates_refreshed = { error: (err as Error).message };
  }

  // 6. Reminder de parte diario en borrador (corre 4h después del cron de
  //    draft → si el admin no envió en esa ventana, ping in-app).
  try {
    const admin = createAdminClient();
    const { data: enabledOrgs } = await admin
      .from("parte_diario_settings")
      .select("organization_id, timezone")
      .eq("enabled", true);
    const { fireParteDiarioReminder } = await import("@/lib/actions/parte-diario");
    let reminders = 0;
    for (const s of (enabledOrgs ?? []) as {
      organization_id: string;
      timezone: string;
    }[]) {
      const localYmd = new Intl.DateTimeFormat("en-CA", {
        timeZone: s.timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
      try {
        const res = await fireParteDiarioReminder(s.organization_id, localYmd);
        if (!res.skipped) reminders += 1;
      } catch (err) {
        console.warn("[cron/daily-dispatch] parte-diario reminder failed", err);
      }
    }
    results.parte_diario_reminders = { fired: reminders };
  } catch (err) {
    results.parte_diario_reminders = { error: (err as Error).message };
  }

  // 7. Reset semanal de Limpieza / Mantenimiento / Tareas (lunes 00:00 ART).
  //    El cron corre 03:00 UTC = 00:00 ART; gateamos por día-de-semana en ART
  //    para archivar sólo una vez por semana. Marca archived_at=now() sobre
  //    tareas en estados terminales — quedan accesibles vía toggle "Ver
  //    historial" pero salen del tablero activo.
  try {
    const artDay = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Argentina/Buenos_Aires",
      weekday: "long",
    }).format(new Date());

    if (artDay === "Monday") {
      const admin = createAdminClient();
      const archivedAt = new Date().toISOString();

      const { data: cleaning, error: cleaningErr } = await admin
        .from("cleaning_tasks")
        .update({ archived_at: archivedAt })
        .is("archived_at", null)
        .in("status", ["completada", "verificada", "cancelada"])
        .select("id");
      if (cleaningErr) throw new Error(`cleaning: ${cleaningErr.message}`);

      const { data: tickets, error: ticketsErr } = await admin
        .from("maintenance_tickets")
        .update({ archived_at: archivedAt })
        .is("archived_at", null)
        .in("status", ["resuelto", "cerrado"])
        .select("id");
      if (ticketsErr) throw new Error(`tickets: ${ticketsErr.message}`);

      const { data: concierge, error: conciergeErr } = await admin
        .from("concierge_requests")
        .update({ archived_at: archivedAt })
        .is("archived_at", null)
        .in("status", ["completada", "rechazada", "cancelada"])
        .select("id");
      if (conciergeErr) throw new Error(`concierge: ${conciergeErr.message}`);

      results.weekly_archive = {
        ran: true,
        cleaning: cleaning?.length ?? 0,
        tickets: tickets?.length ?? 0,
        concierge: concierge?.length ?? 0,
      };
    } else {
      results.weekly_archive = { ran: false, art_day: artDay };
    }
  } catch (err) {
    results.weekly_archive = { error: (err as Error).message };
  }

  // 8. Expirar booking_requests vencidas. Las solicitudes de reserva del
  //    marketplace tienen expires_at; si el staff no las aprueba/rechaza a
  //    tiempo quedan colgadas en "pendiente" para siempre (el badge y la lista
  //    de reservas-pendientes se contradicen). Las pasamos a "expirada".
  try {
    const admin = createAdminClient();
    const { data: expired, error: expiredErr } = await admin
      .from("booking_requests")
      .update({ status: "expirada" })
      .eq("status", "pendiente")
      .lt("expires_at", new Date().toISOString())
      .select("id");
    if (expiredErr) throw new Error(expiredErr.message);
    results.booking_requests_expired = { count: expired?.length ?? 0 };
  } catch (err) {
    results.booking_requests_expired = { error: (err as Error).message };
  }

  // 9. Alquileres tradicionales: índices (INDEC/BCRA), ajustes automáticos,
  //    cargos del mes, comprobantes esperados y avisos (mora, vencimientos).
  //    Sólo orgs con organizations.rentals_enabled (migración 068).
  try {
    const { runRentalsDaily } = await import("@/lib/rentals/server/cron");
    results.rentals = await runRentalsDaily(createAdminClient());
  } catch (err) {
    results.rentals = { error: (err as Error).message };
  }

  // 10. Avisos: cerrar lo que dejó de ser verdad (src/lib/alerts/policy.ts).
  //     Va al final a propósito: corre después de que los pasos de arriba
  //     crearon lo de hoy y cobraron/archivaron lo de ayer.
  try {
    const { sweepAlerts } = await import("@/lib/alerts/sweep");
    results.alerts_sweep = await sweepAlerts(createAdminClient());
  } catch (err) {
    results.alerts_sweep = { error: (err as Error).message };
  }

  // 11. Administración: bajar de ARCA lo facturado por web service (una tanda
  //     por conexión; lo que no entra hoy sigue mañana desde donde quedó).
  try {
    const { runArcaBackgroundSync } = await import("@/lib/admin/server/arca");
    results.arca = await runArcaBackgroundSync();
  } catch (err) {
    results.arca = { error: (err as Error).message };
  }

  const duration_ms = Date.now() - startedAt;
  console.log(`[cron/daily-dispatch] completed in ${duration_ms}ms`, results);
  return NextResponse.json({ ok: true, duration_ms, ...results });
}
