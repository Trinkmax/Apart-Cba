import { redirect } from "next/navigation";
import Link from "next/link";
import {
  Sparkles,
  Wrench,
  ListTodo,
  LogOut,
  Building2,
  MessageSquareText,
  ScrollText,
  Monitor,
} from "lucide-react";
import { getSessionContext } from "@/lib/actions/auth";
import { getCurrentOrg } from "@/lib/actions/org";
import { FinanceAccessProvider } from "@/components/mobile/finance-access-context";
import { financeAccessFor } from "@/lib/admin/server/finance";
import { isAdminLevel } from "@/lib/permissions";
import { InstallAppListener } from "@/components/pwa/install-app-prompt";
import { InstallAppButton } from "@/components/pwa/install-app-menu-item";
import { LiveProvider } from "@/lib/realtime/live-context";
import { LiveIndicator } from "@/components/realtime/live-indicator";
import { signOut } from "@/lib/actions/auth";
import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { UserRole } from "@/lib/types/database";
import { AppHeader } from "@/components/mobile/app-header";
import { MobileShell } from "@/components/mobile/mobile-shell";
import { firstNameOf } from "@/lib/tex/names";

// Techo de wall-clock para todo /m/* (páginas y Server Actions; una page puede
// pisarlo con un valor mayor). Acota cuánto tiempo queda reservada y facturando
// una instancia Fluid si Supabase se cuelga (default Pro: 300 s). El timeout
// por request vive en el fetch de src/lib/supabase/server.ts; esto es la red
// de contención. No bajar de 60: la subida de fotos de mantenimiento (hasta
// 15 MB) hacia Storage pasa por acá.
export const maxDuration = 60;

function getInitials(name: string | null | undefined): string {
  if (!name) return "U";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

interface MobileNavItem {
  href: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string;
  roles?: UserRole[];
}

const MOBILE_NAV: MobileNavItem[] = [
  { href: "/m", icon: Building2, label: "Inicio" },
  {
    href: "/m/parte-diario",
    icon: ScrollText,
    label: "Parte",
    roles: ["admin", "recepcion", "limpieza", "mantenimiento"],
  },
  { href: "/m/crm/inbox", icon: MessageSquareText, label: "CRM", roles: ["admin", "recepcion"] },
  {
    href: "/m/limpieza",
    icon: Sparkles,
    label: "Limpieza",
    roles: ["admin", "limpieza", "recepcion"],
  },
  {
    href: "/m/mantenimiento",
    icon: Wrench,
    label: "Tickets",
    roles: ["admin", "mantenimiento", "recepcion"],
  },
  { href: "/m/tareas", icon: ListTodo, label: "Tareas", roles: ["admin", "recepcion"] },
];

export default async function MobileLayout({ children }: { children: React.ReactNode }) {
  const session = await getSessionContext();
  if (!session) redirect("/login");
  const { organization, role } = await getCurrentOrg();
  // La versión móvil es de operación (limpieza, mantenimiento, parte diario):
  // el propietario no tiene nada que hacer acá y sus pantallas no están acotadas.
  if (role === "owner_view") redirect("/dashboard");

  const visibleItems = MOBILE_NAV.filter((it) => !it.roles || it.roles.includes(role));
  const financeAccess = await financeAccessFor({ orgId: organization.id, userId: session.userId, role, adminEnabled: Boolean(organization.admin_enabled) }).catch(() => false);

  return (
    <FinanceAccessProvider value={financeAccess}>
    <LiveProvider
      organizationId={organization.id}
      userId={session.userId}
      role={role}
      timezone={organization.timezone}
    >
    <div className="min-h-svh bg-background flex flex-col">
      {/* Top bar */}
      {/* En el celular manda el shell nuevo (AppHeader + barra de vidrio); esto queda para la compu. */}
      <header className="sticky top-0 z-30 bg-background/90 backdrop-blur-xl border-b safe-top safe-x max-md:hidden">
        <div className="px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <Logo size="sm" />
            <LiveIndicator />
          </div>
          <div className="flex items-center gap-2">
            {/* Ícono en inicio/Dock para quien vive en esta versión. Se
                esconde solo cuando ya corre instalada. */}
            <InstallAppButton />
            {/* Sólo admin/recepción operan el PMS de escritorio; limpieza y
                mantenimiento no tienen nada que hacer ahí. */}
            {isAdminLevel(role) && (
              <Link
                href="/dashboard"
                className="tap inline-flex items-center gap-1 h-8 px-2 rounded-md text-xs text-muted-foreground hover:text-foreground hover:bg-accent/50"
              >
                <Monitor size={14} />
                <span className="hidden sm:inline">Versión completa</span>
              </Link>
            )}
            <Link href="/m/perfil" className="tap" aria-label="Mi perfil">
              <Avatar className="size-9">
                {session.profile.avatar_url && (
                  <AvatarImage
                    src={session.profile.avatar_url}
                    alt={session.profile.full_name ?? "Mi perfil"}
                  />
                )}
                <AvatarFallback className="text-xs">
                  {getInitials(session.profile.full_name)}
                </AvatarFallback>
              </Avatar>
            </Link>
            <form action={signOut}>
              <Button type="submit" size="icon" variant="ghost" className="size-9 tap">
                <LogOut size={16} />
              </Button>
            </form>
          </div>
        </div>
      </header>

      <AppHeader
        role={role}
        rentalsEnabled={organization.rentals_enabled}
        adminEnabled={organization.admin_enabled}
        notifications={session.notifications}
        unreadCount={session.unreadCount}
      />

      <InstallAppListener />

      {/* Content — en la compu el pb compensa la bottom nav vieja; en el celular lo reserva el shell. */}
      <main data-shell-main className="flex-1 md:pb-[calc(5rem+env(safe-area-inset-bottom))]">{children}</main>

      {/* Bottom nav — usamos gridTemplateColumns inline para ser flexible al
          número de items visibles según rol (3 a 6). */}
      <nav className="fixed bottom-0 inset-x-0 z-20 bg-background/95 backdrop-blur-xl border-t safe-bottom safe-x max-md:hidden">
        <div
          className="grid max-w-md mx-auto"
          style={{ gridTemplateColumns: `repeat(${visibleItems.length}, minmax(0, 1fr))` }}
        >
          {visibleItems.map((it) => {
            const Icon = it.icon;
            return (
              <Link
                key={it.href}
                href={it.href}
                className="flex flex-col items-center gap-1 py-2.5 hover:bg-accent/50 active:bg-accent transition-colors tap"
              >
                <Icon size={20} />
                <span className="text-[10px] font-medium">{it.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
    <MobileShell
      role={role}
      rentalsEnabled={organization.rentals_enabled}
      adminEnabled={organization.admin_enabled}
      texEnabled={organization.tex_enabled}
      userId={session.userId}
      user={{
        fullName: session.profile.full_name ?? "Vos",
        firstName: firstNameOf(session.profile.full_name),
        avatarUrl: session.profile.avatar_url,
      }}
      org={{ id: organization.id, name: organization.name }}
      memberships={session.memberships.map((m) => ({
        id: m.organization.id,
        name: m.organization.name,
        role: m.role,
      }))}
      unreadCount={session.unreadCount}
      pendingRequests={0}
    />
    </LiveProvider>
    </FinanceAccessProvider>
  );
}
