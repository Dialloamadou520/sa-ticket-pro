import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight } from "lucide-react";
import {
  PhysicalTickets,
  type PhysicalBatchRow,
  type PhysicalCategoryOption,
} from "@/components/dashboard/physical-tickets";
import { getManageableEventById, getPhysicalBatches } from "@/lib/data/dashboard";
import { getTicketDesigns } from "@/lib/data/ticket-designs";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { formatDate, formatDateShort, formatPrice, isEventPast } from "@/lib/format";
import { getTierTheme } from "@/lib/tier-theme";
import type { TicketTier } from "@/lib/types";

export const metadata: Metadata = { title: "Billets physiques" };

type TierRow = Pick<TicketTier, "id" | "name" | "price">;

async function getTiers(eventId: string): Promise<TierRow[]> {
  if (!isSupabaseConfigured) return [];
  const { data } = await createAdminClient()
    .from("ticket_tiers")
    .select("id, name, price")
    .eq("event_id", eventId)
    .order("position");
  return (data as TierRow[]) ?? [];
}

export default async function PhysicalTicketsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const manageable = await getManageableEventById(id);
  if (!manageable) notFound();
  const { event, isOwner } = manageable;

  const [{ ready, batches }, tiers, designs] = await Promise.all([
    getPhysicalBatches(id),
    getTiers(id),
    getTicketDesigns([id]),
  ]);

  const defaultCategory = TICKET_TYPE_LABELS[event.ticket_type];
  const byCategory = new Map<
    string,
    { name: string; active: number; scanned: number; scannedRevenue: number }
  >();
  const rows: PhysicalBatchRow[] = batches.map((b) => {
    const tier = tiers.find((t) => t.id === b.tier_id);
    const category = b.tier_name ?? defaultCategory;
    const unitPrice = b.price ?? (tier ? tier.price : event.price);
    const active = Math.max(0, b.quantity - b.cancelled);
    const acc = byCategory.get(category) ?? {
      name: category,
      active: 0,
      scanned: 0,
      scannedRevenue: 0,
    };
    acc.active += active;
    acc.scanned += b.scanned;
    acc.scannedRevenue += b.scanned * unitPrice;
    byCategory.set(category, acc);
    return {
      id: b.id,
      label: b.label,
      category,
      price: formatPrice(unitPrice),
      color: getTierTheme(category).pdf,
      quantity: b.quantity,
      firstNumber: b.first_number,
      lastNumber: b.lastNumber,
      scanned: b.scanned,
      cancelled: b.cancelled,
      date: formatDateShort(b.created_at),
    };
  });
  const categoryBreakdown = [...byCategory.values()].sort(
    (a, b) => b.scanned - a.scanned || b.active - a.active
  );
  const totalScannedRevenue = categoryBreakdown.reduce(
    (s, c) => s + c.scannedRevenue,
    0
  );

  // Catégories proposées : celles vendues en ligne, puis celles créées pour
  // des lots papier précédents (dernier prix utilisé), sinon la catégorie
  // unique de l'événement.
  const categories: PhysicalCategoryOption[] = tiers.map((t) => ({
    value: `tier:${t.id}`,
    label: `${t.name} — ${formatPrice(t.price)}`,
  }));
  if (tiers.length === 0) {
    categories.push({ value: "default", label: `${defaultCategory} — ${formatPrice(event.price)}` });
  }
  const seen = new Set<string>();
  for (const b of batches) {
    if (b.tier_id || !b.tier_name || seen.has(b.tier_name)) continue;
    seen.add(b.tier_name);
    categories.push({
      value: `phys:${b.id}`,
      label: `${b.tier_name} — ${formatPrice(b.price ?? 0)} (papier)`,
    });
  }

  const total = rows.reduce((s, r) => s + r.quantity - r.cancelled, 0);
  const scanned = rows.reduce((s, r) => s + r.scanned, 0);

  return (
    <div className="space-y-6">
      <nav className="flex items-center gap-1 text-sm text-slate-500">
        <Link href="/dashboard/billets-physiques" className="hover:text-brand-600">
          Billets physiques
        </Link>
        <ChevronRight className="h-4 w-4" />
        <span className="truncate text-slate-700">{event.title}</span>
      </nav>

      <div className="min-w-0">
        <h1 className="text-xl font-bold break-words text-slate-900 sm:text-2xl">
          {event.title}
        </h1>
        <p className="text-sm text-slate-500">
          {total.toLocaleString("fr-FR")} billet{total > 1 ? "s" : ""} papier ·{" "}
          {scanned.toLocaleString("fr-FR")} scanné{scanned > 1 ? "s" : ""}
          {isOwner && scanned > 0 && ` · ${formatPrice(totalScannedRevenue)}`}
        </p>
      </div>

      {categoryBreakdown.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="border-b border-slate-100 px-4 py-3 sm:px-5">
            <h2 className="text-sm font-semibold text-slate-900">
              Tickets physiques scannés par catégorie
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-100 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 sm:px-5">Catégorie</th>
                  <th className="px-3 py-2.5 text-right">Imprimés</th>
                  <th className="px-3 py-2.5 text-right">Scannés</th>
                  <th className="px-3 py-2.5 text-right">Non scannés</th>
                  {isOwner && (
                    <th className="px-4 py-2.5 text-right sm:px-5">
                      Montant scanné
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {categoryBreakdown.map((c) => {
                  const theme = getTierTheme(c.name);
                  const remaining = Math.max(0, c.active - c.scanned);
                  return (
                    <tr key={c.name} className="hover:bg-slate-50/60">
                      <td className="px-4 py-2.5 font-medium text-slate-900 sm:px-5">
                        <span className="flex items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${theme.dot}`}
                          />
                          {c.name}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-700">
                        {c.active.toLocaleString("fr-FR")}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-emerald-700">
                        {c.scanned.toLocaleString("fr-FR")}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-500">
                        {remaining.toLocaleString("fr-FR")}
                      </td>
                      {isOwner && (
                        <td className="px-4 py-2.5 text-right font-semibold text-emerald-700 sm:px-5">
                          {formatPrice(c.scannedRevenue)}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold text-slate-900">
                <tr>
                  <td className="px-4 py-2.5 sm:px-5">TOTAL</td>
                  <td className="px-3 py-2.5 text-right">
                    {total.toLocaleString("fr-FR")}
                  </td>
                  <td className="px-3 py-2.5 text-right text-emerald-700">
                    {scanned.toLocaleString("fr-FR")}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-600">
                    {Math.max(0, total - scanned).toLocaleString("fr-FR")}
                  </td>
                  {isOwner && (
                    <td className="px-4 py-2.5 text-right text-emerald-700 sm:px-5">
                      {formatPrice(totalScannedRevenue)}
                    </td>
                  )}
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      <PhysicalTickets
        eventId={id}
        eventSlug={event.slug}
        event={{
          title: event.title,
          date: formatDate(event.starts_at),
          location: `${event.location}${event.city ? `, ${event.city}` : ""}`,
        }}
        categories={categories}
        batches={rows}
        designs={designs[id] ?? {}}
        ready={ready}
        closed={isEventPast(event)}
      />
    </div>
  );
}
