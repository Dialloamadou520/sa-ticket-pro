import { Phone } from "lucide-react";
import {
  TicketView,
  type TicketViewData,
} from "@/components/tickets/ticket-view";
import { formatDate } from "@/lib/format";
import { getTicketDesigns, getTierNamesById } from "@/lib/data/ticket-designs";
import { pickDesign } from "@/lib/tickets/ticket-design";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import type { Ticket, TicketStatus } from "@/lib/types";

const STATUS_BADGE: Record<TicketStatus, { label: string; className: string }> =
  {
    valid: { label: "Valide", className: "bg-emerald-100 text-emerald-700" },
    used: { label: "Déjà scanné", className: "bg-slate-100 text-slate-600" },
    cancelled: { label: "Annulé", className: "bg-red-100 text-red-700" },
    refunded: { label: "Remboursé", className: "bg-amber-100 text-amber-700" },
  };

/** Résultats de recherche d'un ticket perdu (admin et organisateur). */
export async function TicketRecoveryResults({
  query,
  tickets,
}: {
  query: string;
  tickets: (Ticket & { phone?: string | null })[];
}) {
  if (!query) return null;
  const [designs, tierNames] = await Promise.all([
    getTicketDesigns(tickets.map((t) => t.event_id)),
    getTierNamesById(tickets.map((t) => t.tier_id)),
  ]);
  return (
    <>
      <p className="text-sm text-slate-500">
        {tickets.length === 0
          ? `Aucun ticket trouvé pour « ${query} ».`
          : `${tickets.length} ticket${tickets.length > 1 ? "s" : ""} trouvé${
              tickets.length > 1 ? "s" : ""
            } pour « ${query} ».`}
      </p>

      <div className="space-y-5">
        {tickets.map((t) => {
          const badge = STATUS_BADGE[t.status];
          const label = t.tier_name ?? (t.tier_id ? tierNames[t.tier_id] : undefined) ?? TICKET_TYPE_LABELS[t.ticket_type];
          const eventDesigns = designs[t.event_id];
          const design =
            pickDesign(eventDesigns, label) ??
            (t.tier_id && tierNames[t.tier_id] ? pickDesign(eventDesigns, tierNames[t.tier_id]) : undefined);
          const data: TicketViewData = {
            id: t.id,
            eventTitle: t.event?.title ?? "Événement",
            date: t.event ? formatDate(t.event.starts_at) : "",
            location: t.event
              ? `${t.event.location}${t.event.city ? `, ${t.event.city}` : ""}`
              : "",
            holderName: t.holder_name ?? "",
            ticketType: label,
            qrToken: t.qr_token,
            design,
          };
          return (
            <div key={t.id}>
              <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                <span
                  className={`rounded-full px-2 py-0.5 font-medium ${badge.className}`}
                >
                  {badge.label}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 font-medium ${
                    t.is_team
                      ? "bg-amber-100 text-amber-800"
                      : t.is_physical
                        ? "bg-violet-100 text-violet-700"
                        : "bg-sky-100 text-sky-700"
                  }`}
                >
                  {t.is_team
                    ? "Équipe"
                    : t.is_physical
                      ? "Billet physique"
                      : t.is_invitation
                        ? "Invitation"
                        : "Numérique"}
                </span>
                {t.holder_email && (
                  <span className="font-medium break-all text-slate-700">
                    {t.holder_email}
                  </span>
                )}
                {t.phone && (
                  <a
                    href={`tel:${t.phone.replace(/\s/g, "")}`}
                    className="inline-flex items-center gap-1 font-medium text-brand-700"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    {t.phone}
                  </a>
                )}
                <span>
                  {t.is_physical ? "Généré le" : "Acheté le"}{" "}
                  {formatDate(t.created_at)}
                </span>
              </div>
              <TicketView ticket={data} />
            </div>
          );
        })}
      </div>
    </>
  );
}
