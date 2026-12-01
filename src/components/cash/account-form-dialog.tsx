"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { money } from "@/lib/tex/format";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Wallet } from "lucide-react";
import { createAccount, updateAccount, type AccountInput } from "@/lib/actions/cash";
import type { CashAccount } from "@/lib/types/database";

const COLORS = ["#0F766E", "#3B82F6", "#A855F7", "#EC4899", "#F59E0B", "#10B981", "#EF4444", "#64748B"];

interface AccountFormDialogProps {
  children?: React.ReactNode;
  account?: CashAccount;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function AccountFormDialog({
  children,
  account,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: AccountFormDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (o: boolean) => {
    if (!isControlled) setInternalOpen(o);
    controlledOnOpenChange?.(o);
  };
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const isEdit = !!account;
  const [form, setForm] = useState<AccountInput>({
    name: account?.name ?? "",
    type: account?.type ?? "efectivo",
    currency: account?.currency ?? "ARS",
    opening_balance: account?.opening_balance ?? 0,
    account_number: account?.account_number ?? "",
    bank_name: account?.bank_name ?? "",
    notes: account?.notes ?? "",
    color: account?.color ?? "#0F766E",
    icon: account?.icon ?? "wallet",
    is_expense_default: account?.is_expense_default ?? false,
  });

  function set<K extends keyof AccountInput>(k: K, v: AccountInput[K]) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        if (isEdit && account) {
          await updateAccount(account.id, form);
          toast.success("Cuenta actualizada");
        } else {
          await createAccount(form);
          toast.success("Cuenta creada");
        }
        setOpen(false);
        router.refresh();
      } catch (e) {
        toast.error("Error", { description: (e as Error).message });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{isEdit ? "Editar cuenta" : "Nueva cuenta"}</DialogTitle></DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label>Nombre *</Label>
            <Input required autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Caja efectivo, Galicia ARS, MP, USDT..." />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Tipo</Label>
              <Select value={form.type} onValueChange={(v) => set("type", v as AccountInput["type"])}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="efectivo">Efectivo</SelectItem>
                  <SelectItem value="banco">Banco</SelectItem>
                  <SelectItem value="mp">Mercado Pago</SelectItem>
                  <SelectItem value="crypto">Cripto</SelectItem>
                  <SelectItem value="tarjeta">Tarjeta</SelectItem>
                  <SelectItem value="otro">Otro</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Moneda</Label>
              <Select value={form.currency} onValueChange={(v) => set("currency", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ARS">ARS</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                  <SelectItem value="EUR">EUR</SelectItem>
                  <SelectItem value="USDT">USDT</SelectItem>
                  <SelectItem value="USDC">USDC</SelectItem>
                  <SelectItem value="BTC">BTC</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {isEdit && account?.opening_balance_at ? (
            <div className="rounded-lg border bg-muted/40 px-3 py-2.5 text-[12px] leading-snug text-muted-foreground">
              Arrancó el {new Date(account.opening_balance_at).toLocaleDateString("es-AR", { day: "numeric", month: "long" })} con{" "}
              <span className="font-medium text-foreground tabular-nums">{money(Number(account.opening_balance), account.currency)}</span>. Para corregirlo,
              andá a <Link href="/dashboard/caja/arqueo" className="font-medium text-foreground underline underline-offset-2">Arqueo</Link>: queda anotado quién lo cambió.
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>{isEdit ? "Saldo inicial" : "¿Cuánto hay hoy en esta cuenta?"}</Label>
              <Input
                type="number"
                step="0.01"
                inputMode="decimal"
                value={form.opening_balance}
                onChange={(e) => set("opening_balance", Number(e.target.value))}
                placeholder="0,00"
              />
              <p className="text-[11px] text-muted-foreground leading-snug">
                {isEdit
                  ? "Esta cuenta todavía no tiene punto de partida: ponéselo desde Arqueo para que su saldo sea el real."
                  : "Es el saldo con el que arranca. Desde ahora se suma todo lo que entra y sale."}
              </p>
            </div>
          )}
          {form.type === "banco" && (
            <>
              <div className="space-y-1.5">
                <Label>Banco</Label>
                <Input value={form.bank_name ?? ""} onChange={(e) => set("bank_name", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Número / CBU</Label>
                <Input value={form.account_number ?? ""} onChange={(e) => set("account_number", e.target.value)} />
              </div>
            </>
          )}
          <div className="space-y-1.5">
            <Label>Color</Label>
            <div className="flex gap-2 flex-wrap">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="size-8 rounded-md ring-offset-2 transition-all"
                  style={{
                    backgroundColor: c,
                    boxShadow: form.color === c ? `0 0 0 2px ${c}, 0 0 0 4px white` : undefined,
                  }}
                  onClick={() => set("color", c)}
                />
              ))}
            </div>
          </div>
          <label className="flex items-start justify-between gap-3 rounded-lg border bg-muted/30 p-3 cursor-pointer">
            <span className="flex items-start gap-2.5 min-w-0">
              <Wallet size={16} className="text-primary mt-0.5 shrink-0" />
              <span className="min-w-0">
                <span className="text-sm font-medium block">Cuenta de gastos corrientes</span>
                <span className="text-[11px] text-muted-foreground leading-snug block">
                  El botón &ldquo;Registrar gasto&rdquo; del inicio debita de esta cuenta por defecto. Solo una por organización.
                </span>
              </span>
            </span>
            <Switch
              checked={form.is_expense_default}
              onCheckedChange={(v) => set("is_expense_default", v)}
              className="mt-0.5 shrink-0"
            />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancelar</Button>
            <Button type="submit" disabled={isPending}>
              {isPending && <Loader2 className="animate-spin" />}
              {isEdit ? "Guardar" : "Crear"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
