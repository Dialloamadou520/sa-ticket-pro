"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Ban, Loader2, Phone, QrCode, ShieldCheck, Trash2, Users } from "lucide-react";
import { Input, Label, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { TicketView, type TicketViewData } from "@/components/tickets/ticket-view";
import {
  cancelTeamTicket,
  createTeamTickets,
  deleteTeamTicket,
  type TeamTicketFormState,
} from "@/app/admin/actions";
import { formatDate } from "@/lib/format";
import { pickDesign, type TicketDesignMap } from "@/lib/tickets/ticket-design";
import type { TicketStatus } from "@/lib/types";

export interface TeamEventOption {
  id: string;
  title: string;
  dateLabel: string;
  tiers: { id: string; name: string }[];
}

export interface TeamTicketRow {
  id: string;
  eventId: string;
  eventTitle: string;
  eventDate: string;
  eventLocation: string;
  name: string;
  phone: string | null;
  email: string | null;
  ticketType: string;
  designCategory: string;
  status: TicketStatus;
  qrToken: string;
  createdAt: string;
}

interface Props {
  events: TeamEventOption[];
  tickets: TeamTicketRow[];
  designs: Record<string, TicketDesignMap>;
  ready: boolean;
}

const STATUS: Record<TicketStatus, { label: string; className: string }> = {
  valid: { label: "Valide", className: "bg-emerald-100 text-emerald-700" },
  used: { label: "Entré", className: "bg-slate-100 text-slate-600" },
  cancelled: { label: "Annulé", className: "bg-red-100 text-red-700" },
  refunded: { label: "Annulé", className: "bg-red-100 text-red-700" },
};

export function AdminTeamTickets({ events, tickets, designs, ready }: Props) {
  const [state, formAction, pending] = useActionState<TeamTicketFormState, FormData>(
    createTeamTickets,
    {}
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [selectedEventId, setSelectedEventId] = useState<string>(events[0]?.id ?? "");
  const [selectedTierId, setSelectedTierId] = useState<string>(events[0]?.tiers[0]?.id ?? "");
  const [filterEventId, setFilterEventId] = useState<string>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? events[0];
  const eventDesigns = selectedEvent ? designs[selectedEvent.id] : undefined;
  const tierPreviews = (selectedEvent?.tiers ?? [])
    .map((tier) => ({
      tier,
      design: pickDesign(eventDesigns, tier.name),
    }))
    .filter((item): item is { tier: { id: string; name: string }; design: NonNullable<typeof item.design> } =>
      Boolean(item.design)
    );

  useEffect(() => {
    if (state.tickets?.length) {
      const n = state.tickets.length;
      toast.success(n > 1 ? `${n} tickets équipe générés.` : "Ticket équipe généré.");
      formRef.current?.reset();
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state]);

  const visible =
    filterEventId === "all"
      ? tickets
      : tickets.filter((t) => t.eventId === filterEventId);

  function toView(r: TeamTicketRow): TicketViewData {
    return {
      id: r.id,
      eventTitle: r.eventTitle,
      date: r.eventDate,
      location: r.eventLocation,
      holderName: r.name,
      ticketType: r.ticketType,
      qrToken: r.qrToken,
      design: pickDesign(designs[r.eventId], r.designCategory),
    };
  }

  function onCancel(id: string) {
    if (!window.confirm("Annuler ce ticket équipe ? Le QR code sera refusé au scanner.")) return;
    setBusyId(id);
    startTransition(async () => {
      await cancelTeamTicket(id);
      toast.success("Ticket équipe annulé.");
      setBusyId(null);
    });
  }

  function onDelete(id: string) {
    if (!window.confirm("Supprimer définitivement ce ticket équipe ?")) return;
    setBusyId(id);
    startTransition(async () => {
      await deleteTeamTicket(id);
      toast.success("Ticket équipe supprimé.");
      setBusyId(null);
    });
  }

  return (
    <div className="space-y-6">
      {!ready && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Les tickets équipe ne sont pas encore activés sur la base de données
          (migration <code>0027_team_tickets.sql</code> à lancer dans Supabase).
        </div>
      )}

      <form
        ref={formRef}
        action={formAction}
        className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        <div>
          <h2 className="flex items-center gap-2 font-semibold text-slate-900">
            <ShieldCheck className="h-5 w-5 text-brand-600" /> Générer un ticket équipe
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Réservé au Super Admin : visible uniquement ici, invisible côté organisateur
            et exclu des statistiques de ventes. Le QR code passe normalement au scanner.
          </p>
        </div>

        {events.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500">
            Aucun événement disponible.
          </p>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="team-event">Événement *</Label>
                <Select
                  id="team-event"
                  name="event_id"
                  required
                  value={selectedEvent?.id ?? ""}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedEventId(nextId);
                    const nextEv = events.find((ev) => ev.id === nextId);
                    setSelectedTierId(nextEv?.tiers[0]?.id ?? "");
                  }}
                  className="text-base sm:text-sm"
                >
                  {events.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title} ({e.dateLabel})
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="team-tier">Catégorie de ticket</Label>
                <Select
                  id="team-tier"
                  name="tier_id"
                  value={selectedTierId}
                  onChange={(e) => setSelectedTierId(e.target.value)}
                  className="text-base sm:text-sm"
                >
                  {(selectedEvent?.tiers ?? []).map((tier) => {
                    const hasDesign = Boolean(pickDesign(eventDesigns, tier.name));
                    return (
                      <option key={tier.id} value={tier.id}>
                        {tier.name}{hasDesign ? " (visuel billet intégré)" : ""}
                      </option>
                    );
                  })}
                  <option value="">Équipe (accès générique)</option>
                </Select>
              </div>
              <div>
                <Label htmlFor="team-name">Nom du membre *</Label>
                <Input
                  id="team-name"
                  name="name"
                  required
                  maxLength={80}
                  placeholder="Ex. Amadou Diallo"
                  className="text-base sm:text-sm"
                />
              </div>
              <div>
                <Label htmlFor="team-role">Rôle / Poste (facultatif)</Label>
                <Input
                  id="team-role"
                  name="role"
                  maxLength={40}
                  placeholder="Facultatif (ex. Staff, Contrôleur)"
                  className="text-base sm:text-sm"
                />
              </div>
              <div>
                <Label htmlFor="team-phone">Téléphone</Label>
                <Input
                  id="team-phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  placeholder="77 123 45 67"
                  className="text-base sm:text-sm"
                />
              </div>
              <div>
                <Label htmlFor="team-email">Email</Label>
                <Input
                  id="team-email"
                  name="email"
                  type="email"
                  placeholder="facultatif"
                  className="text-base sm:text-sm"
                />
              </div>
              <div>
                <Label htmlFor="team-qty">Nombre de tickets</Label>
                <Input
                  id="team-qty"
                  name="quantity"
                  type="number"
                  min={1}
                  max={20}
                  defaultValue={1}
                  required
                  className="text-base sm:text-sm"
                />
              </div>
            </div>

            {tierPreviews.length > 0 && (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <p className="text-xs font-medium text-slate-600">
                  Billets physiques intégrés pour cet événement (appliqués automatiquement aux tickets équipe) :
                </p>
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {tierPreviews.map(({ tier, design }) => {
                    const active = selectedTierId === tier.id;
                    return (
                      <button
                        key={tier.id}
                        type="button"
                        onClick={() => setSelectedTierId(tier.id)}
                        className={`overflow-hidden rounded-lg border bg-white text-left transition ${
                          active
                            ? "border-brand-600 ring-2 ring-brand-500/30"
                            : "border-slate-200 hover:border-slate-300"
                        }`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={design.imageUrl}
                          alt={`Billet ${tier.name}`}
                          className="aspect-[179/56] w-full object-cover"
                        />
                        <div className="flex items-center justify-between px-2.5 py-1.5 text-xs">
                          <span className="truncate font-semibold text-slate-800">{tier.name}</span>
                          {active && (
                            <span className="shrink-0 rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-semibold text-brand-700">
                              Sélectionné
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <Button type="submit" disabled={pending || !ready} className="w-full justify-center sm:w-auto">
              {pending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Génération…
                </>
              ) : (
                <>
                  <Users className="h-4 w-4" /> Générer le ticket équipe
                </>
              )}
            </Button>
          </>
        )}
      </form>

      {state.tickets && state.tickets.length > 0 && (
        <section className="space-y-4">
          <p className="text-sm font-medium text-slate-700">
            Ticket{state.tickets.length > 1 ? "s" : ""} équipe prêt{state.tickets.length > 1 ? "s" : ""} :
            partagez le QR, le PDF ou l&apos;image au membre de l&apos;équipe.
          </p>
          {state.tickets.map((t) => (
            <TicketView
              key={t.id}
              ticket={{
                id: t.id,
                eventTitle: t.eventTitle,
                date: formatDate(t.date),
                location: t.location,
                holderName: t.holderName,
                ticketType: t.ticketType,
                qrToken: t.qrToken,
                design: pickDesign(designs[t.eventId], t.designCategory),
              }}
            />
          ))}
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Tickets équipe ({visible.length})
          </span>
          {events.length > 1 && (
            <Select
              aria-label="Filtrer par événement"
              value={filterEventId}
              onChange={(e) => setFilterEventId(e.target.value)}
              className="w-full text-sm sm:w-64"
            >
              <option value="all">Tous les événements</option>
              {events.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
            </Select>
          )}
        </div>

        {visible.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-500">
            Aucun ticket équipe généré pour le moment.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {visible.map((r) => {
              const badge = STATUS[r.status];
              const open = openId === r.id;
              const busy = busyId === r.id;
              return (
                <li key={r.id} className="space-y-3 px-5 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium break-words text-slate-900">{r.name}</p>
                      <p className="text-xs text-slate-500">
                        <span className="font-medium text-slate-700">{r.eventTitle}</span>
                        {" · "}
                        {r.ticketType} · {r.qrToken.slice(0, 8).toUpperCase()} · {r.createdAt}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {r.phone && (
                      <a
                        href={`tel:${r.phone.replace(/\s/g, "")}`}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-brand-50 px-2.5 text-sm font-medium text-brand-700"
                      >
                        <Phone className="h-4 w-4" /> {r.phone}
                      </a>
                    )}
                    {r.status !== "cancelled" && r.status !== "refunded" && (
                      <button
                        type="button"
                        onClick={() => setOpenId(open ? null : r.id)}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <QrCode className="h-4 w-4" /> {open ? "Masquer le billet" : "Voir le billet"}
                      </button>
                    )}
                    {r.status === "valid" && (
                      <button
                        type="button"
                        onClick={() => onCancel(r.id)}
                        disabled={busy}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
                        Annuler
                      </button>
                    )}
                    {r.status !== "used" && (
                      <button
                        type="button"
                        onClick={() => onDelete(r.id)}
                        disabled={busy}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                      >
                        <Trash2 className="h-4 w-4" /> Supprimer
                      </button>
                    )}
                  </div>
                  {open && <TicketView ticket={toView(r)} />}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
