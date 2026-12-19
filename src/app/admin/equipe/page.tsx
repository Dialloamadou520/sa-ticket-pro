import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Users } from "lucide-react";
import {
  AdminTeamTickets,
  type TeamEventOption,
  type TeamTicketRow,
} from "@/components/admin/team-tickets";
import { getAllEvents, getTeamTickets } from "@/lib/data/admin";
import { formatDate, formatDateShort } from "@/lib/format";

export const metadata: Metadata = { title: "Tickets équipe" };

export default async function AdminTeamTicketsPage() {
  const [events, { ready, tickets }] = await Promise.all([
    getAllEvents(),
    getTeamTickets(),
  ]);

  const eventOptions: TeamEventOption[] = events.map((e) => ({
    id: e.id,
    title: e.title,
    dateLabel: formatDateShort(e.starts_at),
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

      <AdminTeamTickets events={eventOptions} tickets={rows} ready={ready} />
    </div>
  );
}
