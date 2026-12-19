import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Users } from "lucide-react";
import {
  AdminTeamTickets,
  type TeamEventOption,
  type TeamTicketRow,
} from "@/components/admin/team-tickets";
import { getAllEvents, getTeamTickets } from "@/lib/data/admin";
import { getTicketDesigns } from "@/lib/data/ticket-designs";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { formatDate, formatDateShort } from "@/lib/format";
import type { TicketTier } from "@/lib/types";

export const metadata: Metadata = { title: "Tickets équipe" };

async function getAllTiers(): Promise<Pick<TicketTier, "id" | "event_id" | "name">[]> {
  if (!isSupabaseConfigured) return [];
  const { data } = await createAdminClient()
    .from("ticket_tiers")
    .select("id, event_id, name")
    .order("position");
  return (data as Pick<TicketTier, "id" | "event_id" | "name">[]) ?? [];
}

export default async function AdminTeamTicketsPage() {
  const [events, { ready, tickets }, tiers] = await Promise.all([
    getAllEvents(),
    getTeamTickets(),
    getAllTiers(),
  ]);

  const designs = await getTicketDesigns(events.map((e) => e.id));

  const tiersByEvent = new Map<string, { id: string; name: string }[]>();
  const tierNameById = new Map<string, string>();
  for (const tier of tiers) {
    tierNameById.set(tier.id, tier.name);
    const list = tiersByEvent.get(tier.event_id) ?? [];
    list.push({ id: tier.id, name: tier.name });
    tiersByEvent.set(tier.event_id, list);
  }

  const eventOptions: TeamEventOption[] = events.map((e) => ({
    id: e.id,
    title: e.title,
    dateLabel: formatDateShort(e.starts_at),
    tiers: tiersByEvent.get(e.id) ?? [],
  }));

  const rows: TeamTicketRow[] = tickets.map((t) => ({
    id: t.id,
    eventId: t.event_id,
    eventTitle: t.event?.title ?? "Événement",
    eventDate: t.event ? formatDate(t.event.starts_at) : "",
    eventLocation: t.event
      ? `${t.event.location}${t.event.city ? `, ${t.event.city}` : ""}`
      : "",
    name: t.holder_name ?? "Membre équipe",
    phone: t.holder_phone ?? null,
    email: t.holder_email ?? null,
    ticketType: t.tier_name ?? "Équipe",
    designCategory: (t.tier_id ? tierNameById.get(t.tier_id) : null) ?? t.tier_name ?? "Équipe",
    status: t.status,
    qrToken: t.qr_token,
    createdAt: formatDateShort(t.created_at),
  }));

  return (
    <div className="space-y-6">
      <Link
        href="/admin"
        className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand-700"
      >
        <ArrowLeft className="h-4 w-4" />
        Retour à l&apos;administration
      </Link>

      <section className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
          <Users className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h1 className="font-semibold text-slate-900">Tickets équipe (Super Admin)</h1>
          <p className="text-xs text-slate-500">
            Générez des accès gratuits pour l&apos;équipe kaypass. Ils s&apos;affichent
            uniquement dans cet espace Super Admin et n&apos;apparaissent pas chez les organisateurs.
          </p>
        </div>
      </section>

      <AdminTeamTickets events={eventOptions} tickets={rows} designs={designs} ready={ready} />
    </div>
  );
}
