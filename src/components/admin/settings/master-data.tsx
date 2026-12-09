"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Building2, Pencil, Plus, Search, Star, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { EmptyNote } from "@/components/admin/ui";
import { cn } from "@/lib/utils";
import { toastActionFailure } from "@/lib/action-failure";
import { deleteEntity, deleteSupplier, saveCategory, saveEntity, saveSupplier } from "@/lib/actions/admin";
import { CASH_CATEGORY_LABEL, CATEGORY_GROUPS, EXPENSE_CASH_CATEGORIES, GROUP_META } from "@/lib/admin/categories";
import { formatCuit } from "@/lib/admin/cuit";
import { HOLDER_COLORS } from "@/lib/admin/holders";
import { TAX_CONDITION_LABEL, plural } from "@/lib/admin/labels";
import type { AdminCategory, AdminEntity, AdminSupplier, CategoryGroup, EntityKind, ExpenseCashCategory, TaxCondition } from "@/lib/admin/types";

const NONE = "__none__";

function useSave() {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string, after?: () => void) => {
    setPending(true);
    try {
      const r = await fn();
      if (!r.ok) return void toast.error(r.error ?? "No se pudo guardar.");
      toast.success(done);
      after?.();
      router.refresh();
    } catch (e) {
      toastActionFailure(e, "No se pudo guardar");
    } finally {
      setPending(false);
    }
  };
  return { pending, run };
}

// ── Titulares ────────────────────────────────────────────────────────────────

type EntityForm = { id?: string; name: string; kind: EntityKind; legal_name: string; cuit: string; tax_condition: TaxCondition | ""; color: string; is_primary: boolean; active: boolean };

export function EntitiesPanel({ entities, accountsByEntity, canEdit }: { entities: AdminEntity[]; accountsByEntity: Record<string, number>; canEdit: boolean }) {
  const [form, setForm] = React.useState<EntityForm | null>(null);
  const { pending, run } = useSave();
  const open = (e?: AdminEntity, kind: EntityKind = "persona") =>
    setForm(
      e
        ? { id: e.id, name: e.name, kind: e.kind, legal_name: e.legal_name ?? "", cuit: e.cuit ?? "", tax_condition: e.tax_condition ?? "", color: e.color ?? HOLDER_COLORS[0], is_primary: e.is_primary, active: e.active }
        : { name: "", kind, legal_name: "", cuit: "", tax_condition: "", color: HOLDER_COLORS[entities.length % HOLDER_COLORS.length], is_primary: false, active: true },
    );
  const set = <K extends keyof EntityForm>(k: K, v: EntityForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">La sociedad y cada persona que tiene una cuenta donde entra o sale plata del negocio. El CUIT hace falta para ARCA y para reconocer a nombre de quién vino una factura.</p>
        {canEdit ? (
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => open(undefined, "persona")}>
              <Plus size={14} /> Persona
            </Button>
            <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => open(undefined, "sociedad")}>
              <Plus size={14} /> Sociedad
            </Button>
          </div>
        ) : null}
      </div>
      {entities.length === 0 ? (
        <EmptyNote icon={UserRound} title="Todavía no hay titulares">
          Cargá la sociedad y a cada persona que cobra o paga por el negocio. Después, en Cuentas, le decís a cada cuenta de quién es.
        </EmptyNote>
      ) : null}
      <ul className={cn("grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3", entities.length === 0 && "hidden")}>
        {entities.map((e) => (
          <li key={e.id} className={cn("flex items-center gap-3 rounded-2xl border bg-card p-3.5", !e.active && "opacity-60")}>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full text-white" style={{ backgroundColor: e.color ?? "#a1a1aa" }}>
              {e.kind === "sociedad" ? <Building2 size={17} /> : <UserRound size={17} />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-[14px] font-semibold">
                {e.name} {e.is_primary ? <Star size={12} className="shrink-0 fill-amber-400 text-amber-400" aria-label="Principal" /> : null}
              </p>
              <p className="truncate text-[11.5px] text-muted-foreground">
                {[e.cuit ? formatCuit(e.cuit) : "Sin CUIT", e.tax_condition ? TAX_CONDITION_LABEL[e.tax_condition] : null, plural(accountsByEntity[e.id] ?? 0, "cuenta", "cuentas")].filter(Boolean).join(" · ")}
              </p>
            </div>
            {canEdit ? (
              <button type="button" onClick={() => open(e)} className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label={`Editar ${e.name}`}>
                <Pencil size={14} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>

      <Dialog open={Boolean(form)} onOpenChange={(o) => (!o ? setForm(null) : undefined)}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Editar titular" : form?.kind === "sociedad" ? "Nueva sociedad" : "Nueva persona"}</DialogTitle>
            <DialogDescription>Los datos fiscales se usan para ARCA; lo demás, para agrupar las cuentas.</DialogDescription>
          </DialogHeader>
          {form ? (
            <div className="grid gap-3">
              <div className="grid grid-cols-[minmax(0,1fr)_9rem] gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ent-name">Nombre</Label>
                  <Input id="ent-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={80} placeholder={form.kind === "sociedad" ? "Como le dicen: «la SAS»" : "Mati"} />
                </div>
                <div className="space-y-1.5">
                  <Label>Es</Label>
                  <Select value={form.kind} onValueChange={(v) => set("kind", v as EntityKind)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sociedad">Sociedad</SelectItem>
                      <SelectItem value="persona">Persona</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ent-legal">{form.kind === "sociedad" ? "Razón social" : "Nombre y apellido"} (como figura en ARCA)</Label>
                <Input id="ent-legal" value={form.legal_name} onChange={(e) => set("legal_name", e.target.value)} maxLength={160} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ent-cuit">CUIT</Label>
                  <Input id="ent-cuit" value={form.cuit} onChange={(e) => set("cuit", e.target.value.replace(/[^\d-]/g, ""))} inputMode="numeric" placeholder="30-12345678-9" />
                </div>
                <div className="space-y-1.5">
                  <Label>Frente al IVA</Label>
                  <Select value={form.tax_condition || NONE} onValueChange={(v) => set("tax_condition", v === NONE ? "" : (v as TaxCondition))}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Sin indicar</SelectItem>
                      {(Object.keys(TAX_CONDITION_LABEL) as TaxCondition[]).map((k) => (
                        <SelectItem key={k} value={k}>
                          {TAX_CONDITION_LABEL[k]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Color</Label>
                <div className="flex flex-wrap gap-1.5">
                  {HOLDER_COLORS.map((c) => (
                    <button key={c} type="button" onClick={() => set("color", c)} className={cn("size-7 rounded-full ring-offset-2 ring-offset-background transition-shadow", form.color === c && "ring-2 ring-foreground")} style={{ backgroundColor: c }} aria-label={`Color ${c}`} />
                  ))}
                </div>
              </div>
              <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[13px]">
                <span>
                  <span className="font-medium">Es el titular principal</span>
                  <span className="block text-[11.5px] text-muted-foreground">Los comprobantes sin receptor claro se le asignan a él.</span>
                </span>
                <Switch checked={form.is_primary} onCheckedChange={(v) => set("is_primary", v)} />
              </label>
              {form.id ? (
                <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[13px]">
                  <span className="font-medium">Activo</span>
                  <Switch checked={form.active} onCheckedChange={(v) => set("active", v)} />
                </label>
              ) : null}
            </div>
          ) : null}
          <DialogFooter className="sm:justify-between">
            {form?.id ? (
              <Button
                type="button"
                variant="ghost"
                className="gap-1.5 text-rose-600 hover:text-rose-700"
                disabled={pending}
                onClick={() => {
                  if (!form.id || !window.confirm(`¿Borrar a ${form.name}? Sus cuentas quedan sin titular.`)) return;
                  void run(() => deleteEntity(form.id!), "Titular borrado.", () => setForm(null));
                }}
              >
                <Trash2 size={14} /> Borrar
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              disabled={pending || !form?.name.trim()}
              className="bg-indigo-600 text-white hover:bg-indigo-700"
              onClick={() => form && void run(() => saveEntity({ ...form, tax_condition: form.tax_condition || null, cuit: form.cuit || null, legal_name: form.legal_name || null }), "Titular guardado.", () => setForm(null))}
            >
              {pending ? "Guardando…" : "Guardar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Rubros ───────────────────────────────────────────────────────────────────

type CategoryForm = { id?: string; name: string; group_key: CategoryGroup; cash_category: ExpenseCashCategory; keywords: string; active: boolean };

export function CategoriesPanel({ categories, canEdit }: { categories: AdminCategory[]; canEdit: boolean }) {
  const [form, setForm] = React.useState<CategoryForm | null>(null);
  const { pending, run } = useSave();
  const set = <K extends keyof CategoryForm>(k: K, v: CategoryForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
          En qué se va la plata. Las palabras clave son las que delatan el rubro en una descripción («epec» → Luz): con ellas se ordenan solos los gastos y Tex sugiere mejor.
        </p>
        {canEdit ? (
          <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => setForm({ name: "", group_key: "operacion", cash_category: "other", keywords: "", active: true })}>
            <Plus size={14} /> Rubro
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {CATEGORY_GROUPS.map((g) => {
          const items = categories.filter((c) => c.group_key === g);
          if (!items.length) return null;
          return (
            <section key={g} className="rounded-2xl border bg-card p-3.5">
              <h3 className="flex items-center gap-2 text-[13px] font-semibold">
                <span className="size-2 rounded-full" style={{ backgroundColor: GROUP_META[g].color }} /> {GROUP_META[g].label}
                <span className="font-normal text-muted-foreground">· {GROUP_META[g].hint}</span>
              </h3>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {items.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      disabled={!canEdit}
                      onClick={() => setForm({ id: c.id, name: c.name, group_key: c.group_key, cash_category: c.cash_category, keywords: c.keywords ?? "", active: c.active })}
                      className={cn("rounded-full border px-2.5 py-1 text-[12.5px] font-medium transition-colors", canEdit && "hover:bg-muted", !c.active && "text-muted-foreground line-through")}
                      title={c.keywords ?? undefined}
                    >
                      {c.name}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      <Dialog open={Boolean(form)} onOpenChange={(o) => (!o ? setForm(null) : undefined)}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Editar rubro" : "Nuevo rubro"}</DialogTitle>
            <DialogDescription>Cada rubro cae en una categoría de Caja: así Caja y Administración dicen lo mismo.</DialogDescription>
          </DialogHeader>
          {form ? (
            <div className="grid gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="cat-name">Nombre</Label>
                <Input id="cat-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={60} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Grupo</Label>
                  <Select value={form.group_key} onValueChange={(v) => set("group_key", v as CategoryGroup)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CATEGORY_GROUPS.map((g) => (
                        <SelectItem key={g} value={g}>
                          {GROUP_META[g].label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>En Caja figura como</Label>
                  <Select value={form.cash_category} onValueChange={(v) => set("cash_category", v as ExpenseCashCategory)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EXPENSE_CASH_CATEGORIES.map((k) => (
                        <SelectItem key={k} value={k}>
                          {CASH_CATEGORY_LABEL[k]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cat-kw">Palabras clave (separadas por coma)</Label>
                <Textarea id="cat-kw" value={form.keywords} onChange={(e) => set("keywords", e.target.value)} rows={3} maxLength={1200} placeholder="epec, luz, electricidad" />
              </div>
              {form.id ? (
                <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[13px]">
                  <span>
                    <span className="font-medium">En uso</span>
                    <span className="block text-[11.5px] text-muted-foreground">Apagado deja de ofrecerse; los gastos que ya lo tienen lo conservan.</span>
                  </span>
                  <Switch checked={form.active} onCheckedChange={(v) => set("active", v)} />
                </label>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" disabled={pending || !form?.name.trim()} className="bg-indigo-600 text-white hover:bg-indigo-700" onClick={() => form && void run(() => saveCategory(form), "Rubro guardado.", () => setForm(null))}>
              {pending ? "Guardando…" : "Guardar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Proveedores ──────────────────────────────────────────────────────────────

type SupplierForm = { id?: string; name: string; cuit: string; default_category_id: string };

export function SuppliersPanel({ suppliers, categories, canEdit }: { suppliers: AdminSupplier[]; categories: AdminCategory[]; canEdit: boolean }) {
  const [form, setForm] = React.useState<SupplierForm | null>(null);
  const [q, setQ] = React.useState("");
  const { pending, run } = useSave();
  const catName = React.useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const filtered = suppliers.filter((s) => !q || fold(`${s.name} ${s.cuit ?? ""}`).includes(fold(q)));
  const set = <K extends keyof SupplierForm>(k: K, v: SupplierForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">Se crean solos al confirmar un comprobante. Si un proveedor tiene una etiqueta habitual, sus próximos gastos la traen puesta.</p>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-56 sm:flex-none">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar proveedor" className="h-9 rounded-full pl-9" />
          </div>
          {canEdit ? (
            <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5" onClick={() => setForm({ name: "", cuit: "", default_category_id: "" })}>
              <Plus size={14} /> Proveedor
            </Button>
          ) : null}
        </div>
      </div>
      {filtered.length === 0 ? (
        <EmptyNote title={suppliers.length === 0 ? "Todavía no hay proveedores" : "Ninguno con ese nombre"}>{suppliers.length === 0 ? "Aparecen solos cuando confirmás el primer comprobante." : undefined}</EmptyNote>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
          {filtered.slice(0, 200).map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0">
                <span className="block truncate text-[13.5px] font-medium">{s.name}</span>
                <span className="block truncate text-[11.5px] text-muted-foreground">
                  {[s.cuit ? formatCuit(s.cuit) : null, s.default_category_id ? catName.get(s.default_category_id) : "Sin etiqueta habitual"].filter(Boolean).join(" · ")}
                </span>
              </span>
              {canEdit ? (
                <button type="button" onClick={() => setForm({ id: s.id, name: s.name, cuit: s.cuit ?? "", default_category_id: s.default_category_id ?? "" })} className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label={`Editar ${s.name}`}>
                  <Pencil size={14} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={Boolean(form)} onOpenChange={(o) => (!o ? setForm(null) : undefined)}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Editar proveedor" : "Nuevo proveedor"}</DialogTitle>
            <DialogDescription>Con el CUIT se lo reconoce en la próxima factura aunque el nombre venga escrito distinto.</DialogDescription>
          </DialogHeader>
          {form ? (
            <div className="grid gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="sup-name">Nombre</Label>
                <Input id="sup-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={160} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sup-cuit">CUIT (opcional)</Label>
                <Input id="sup-cuit" value={form.cuit} onChange={(e) => set("cuit", e.target.value.replace(/[^\d-]/g, ""))} inputMode="numeric" />
              </div>
              <div className="space-y-1.5">
                <Label>Etiqueta habitual</Label>
                <Select value={form.default_category_id || NONE} onValueChange={(v) => set("default_category_id", v === NONE ? "" : v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-[300px]">
                    <SelectItem value={NONE}>Ninguno</SelectItem>
                    {CATEGORY_GROUPS.map((g) => {
                      const items = categories.filter((c) => c.group_key === g && c.active);
                      if (!items.length) return null;
                      return (
                        <SelectGroup key={g}>
                          <SelectLabel className="text-[11px] uppercase tracking-wider">{GROUP_META[g].label}</SelectLabel>
                          {items.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : null}
          <DialogFooter className="sm:justify-between">
            {form?.id ? (
              <Button
                type="button"
                variant="ghost"
                className="gap-1.5 text-rose-600 hover:text-rose-700"
                disabled={pending}
                onClick={() => {
                  if (!form.id || !window.confirm(`¿Borrar a ${form.name}? Sus gastos y comprobantes quedan, sin proveedor.`)) return;
                  void run(() => deleteSupplier(form.id!), "Proveedor borrado.", () => setForm(null));
                }}
              >
                <Trash2 size={14} /> Borrar
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              disabled={pending || !form?.name.trim()}
              className="bg-indigo-600 text-white hover:bg-indigo-700"
              onClick={() => form && void run(() => saveSupplier({ id: form.id, name: form.name, cuit: form.cuit || null, default_category_id: form.default_category_id || null }), "Proveedor guardado.", () => setForm(null))}
            >
              {pending ? "Guardando…" : "Guardar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
