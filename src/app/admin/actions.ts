"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { DiscountType, FeePayer, Payout, TicketTier, TicketType, UserRole } from "@/lib/types";
import { createDexpayPayout, getDexpayPayout } from "@/lib/payments/dexpay";
import {
  archiveEvent,
  purgeDeletedEvent,
  restoreEvent,
} from "@/lib/data/event-trash";
import { MIN_FEE_PERCENT } from "@/lib/payments/commission";

const USER_ROLES: UserRole[] = ["participant", "organizer", "admin"];

const DISCOUNT_TYPES: DiscountType[] = ["percent", "amount"];

async function setEventStatus(id: string, status: "published" | "rejected") {
  if (!isSupabaseConfigured) return;
  const supabase = await createClient();
  await supabase.from("events").update({ status }).eq("id", id);
  revalidatePath("/admin");
}

export async function approveEvent(id: string) {
  await setEventStatus(id, "published");
}

export async function rejectEvent(id: string) {
  await setEventStatus(id, "rejected");
}

/**
 * Vérifie que l'appelant est bien administrateur avant toute mutation.
 * Renvoie son identifiant, utile pour les garde-fous « pas sur soi-même ».
 */
async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Non authentifié.");
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.role !== "admin") throw new Error("Accès réservé aux administrateurs.");
  return user.id;
}

/**
 * Crée un code de vente pour un collaborateur / ambassadeur.
 * `eventId` vide = code valable sur tous les événements ; `discountValue` à 0 =
 * code de simple suivi (aucune réduction pour l'acheteur).
 */
export async function createPromoCode(input: {
  code: string;
  ownerName: string;
  eventId?: string;
  discountType: DiscountType;
  discountValue: number;
}) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const code = input.code.trim().toUpperCase();
  const ownerName = input.ownerName.trim();
  if (!code || !ownerName) throw new Error("Code et nom du collaborateur requis.");
  if (!/^[A-Z0-9_-]{3,20}$/.test(code)) {
    throw new Error("Code invalide : 3 à 20 caractères (lettres, chiffres, - _).");
  }
  if (!DISCOUNT_TYPES.includes(input.discountType)) {
    throw new Error("Type de réduction invalide.");
  }
  const value = Math.max(0, Math.round(input.discountValue) || 0);
  if (input.discountType === "percent" && value > 100) {
    throw new Error("Le pourcentage ne peut pas dépasser 100.");
  }
  const admin = createAdminClient();
  const { error } = await admin.from("promo_codes").insert({
    code,
    owner_name: ownerName,
    event_id: input.eventId || null,
    discount_type: input.discountType,
    discount_value: value,
  });
  if (error) {
    throw new Error(
      error.code === "23505"
        ? "Ce code existe déjà."
        : "Création du code impossible.",
    );
  }
  revalidatePath("/admin/codes-promo");
}

/** Active / désactive un code de vente (les ventes déjà faites sont conservées). */
export async function setPromoCodeActive(id: string, active: boolean) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const admin = createAdminClient();
  const { error } = await admin
    .from("promo_codes")
    .update({ active })
    .eq("id", id);
  if (error) throw new Error("Mise à jour du code impossible.");
  revalidatePath("/admin/codes-promo");
}

/** Supprime un code de vente. Les paiements liés gardent le code en texte. */
export async function deletePromoCode(id: string) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const admin = createAdminClient();
  const { error } = await admin.from("promo_codes").delete().eq("id", id);
  if (error) throw new Error("Suppression impossible.");
  revalidatePath("/admin/codes-promo");
}

/**
 * Publie un événement quel que soit son statut de départ (brouillon, refusé,
 * annulé…), sans attendre que l'organisateur le soumette. Réservé aux admins :
 * passe par le service-role car les RLS de `events` ciblent le propriétaire.
 */
export async function publishEventAsAdmin(id: string) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const admin = createAdminClient();
  const { error } = await admin
    .from("events")
    .update({ status: "published" })
    .eq("id", id);
  if (error) throw new Error("Publication impossible.");
  revalidatePath("/admin");
}

/**
 * Supprime un événement (et, par cascade, ses tickets, paliers, paiements,
 * contrôleurs et scans). L'événement est d'abord archivé dans la corbeille
 * `/admin/corbeille`, d'où l'administrateur peut le restaurer.
 */
export async function deleteEventAsAdmin(id: string) {
  if (!isSupabaseConfigured) return;
  const adminId = await assertAdmin();
  await archiveEvent(id, adminId);
  const admin = createAdminClient();
  await admin.from("events").delete().eq("id", id);
  revalidatePath("/admin");
  revalidatePath("/admin/corbeille");
}

/** Remet en ligne un événement supprimé par erreur, avec ses tickets et ventes. */
export async function restoreEventAsAdmin(id: string) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  await restoreEvent(id);
  revalidatePath("/admin");
  revalidatePath("/admin/corbeille");
}

/** Vide une entrée de la corbeille : l'événement n'est plus récupérable. */
export async function purgeEventAsAdmin(id: string) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  await purgeDeletedEvent(id);
  revalidatePath("/admin/corbeille");
}

/**
 * Définit le taux de commission plateforme d'un événement (0–1, ex. 0.1 = 10 %).
 * Réservé aux administrateurs. Le taux sert au calcul des commissions affichées
 * dans l'administration (par événement, par organisateur, par mois et au global).
 */
export async function setEventCommission(id: string, rate: number) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error("Taux de commission invalide (doit être entre 0 et 1).");
  }
  const admin = createAdminClient();
  await admin
    .from("events")
    .update({ commission_rate: Math.round(rate * 10000) / 10000 })
    .eq("id", id);
  revalidatePath("/admin");
}

/**
 * Désactive un organisateur (soft-delete) : ses événements publiés sont annulés
 * pour disparaître du public, mais aucune donnée n'est supprimée.
 */
export async function removeOrganizer(id: string) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const admin = createAdminClient();
  await admin.from("organizers").update({ disabled: true }).eq("id", id);
  await admin
    .from("events")
    .update({ status: "cancelled" })
    .eq("organizer_id", id)
    .eq("status", "published");
  revalidatePath("/admin");
  revalidatePath(`/admin/organisateurs/${id}`);
}

/**
 * Supprime définitivement un organisateur ainsi que toutes ses données par
 * cascade DB (événements, tickets, paliers, paiements, contrôleurs et scans).
 * Le compte utilisateur (profil/connexion) n'est pas supprimé. Réservé aux admins.
 */
export async function deleteOrganizer(id: string) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const admin = createAdminClient();
  await admin.from("organizers").delete().eq("id", id);
  revalidatePath("/admin");
}

/** Réactive un organisateur précédemment désactivé. */
export async function restoreOrganizer(id: string) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const admin = createAdminClient();
  await admin.from("organizers").update({ disabled: false }).eq("id", id);
  revalidatePath("/admin");
  revalidatePath(`/admin/organisateurs/${id}`);
}

/** Bascule l'état « vérifié » d'un organisateur. */
export async function setOrganizerVerified(id: string, verified: boolean) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  const admin = createAdminClient();
  await admin.from("organizers").update({ verified }).eq("id", id);
  revalidatePath("/admin");
  revalidatePath(`/admin/organisateurs/${id}`);
}

/**
 * Change le rôle d'un utilisateur (participant / organisateur / administrateur).
 * Réservé aux administrateurs. Un admin ne peut pas modifier son propre rôle,
 * pour éviter de se retirer l'accès par mégarde.
 */
export async function setUserRole(userId: string, role: UserRole) {
  if (!isSupabaseConfigured) return;
  const callerId = await assertAdmin();
  if (!USER_ROLES.includes(role)) throw new Error("Rôle invalide.");
  if (userId === callerId) {
    throw new Error("Vous ne pouvez pas modifier votre propre rôle.");
  }
  const admin = createAdminClient();
  const { error } = await admin
    .from("profiles")
    .update({ role })
    .eq("id", userId);
  if (error) throw new Error("Mise à jour du rôle impossible.");
  await admin.auth.admin.updateUserById(userId, { user_metadata: { role } });
  revalidatePath("/admin");
}

/**
 * Donne un rôle à un utilisateur désigné par son email (il doit déjà avoir un
 * compte). Renvoie le nom/email de la personne pour confirmation côté UI.
 */
export async function setUserRoleByEmail(email: string, role: UserRole) {
  if (!isSupabaseConfigured) return null;
  await assertAdmin();
  const clean = email.trim().toLowerCase();
  if (!clean) throw new Error("Email requis.");
  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("id, full_name, email")
    .ilike("email", clean)
    .maybeSingle();
  if (!profile) {
    throw new Error("Aucun compte avec cet email. La personne doit d'abord s'inscrire.");
  }
  await setUserRole(profile.id, role);
  return { name: profile.full_name ?? profile.email ?? clean };
}

/**
 * Règle le pourcentage global des frais de service payés par l'acheteur.
 * De 0 % (aucun frais) à 100 %.
 */
export async function setServiceFeePercent(percent: number) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  if (!Number.isFinite(percent) || percent < MIN_FEE_PERCENT || percent > 100) {
    throw new Error(`Pourcentage invalide (entre ${MIN_FEE_PERCENT} et 100).`);
  }
  const admin = createAdminClient();
  await admin
    .from("app_settings")
    .update({
      service_fee_percent: Math.round(percent * 100) / 100,
      updated_at: new Date().toISOString(),
    })
    .eq("id", true);
  revalidatePath("/admin");
  revalidatePath("/admin/frais");
}

/**
 * Règle les frais d'une catégorie de ticket (Standard, VIP…). `null` remet la
 * catégorie sur le pourcentage global.
 */
export async function setTierFeePercent(tierId: string, percent: number | null) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  if (
    percent !== null &&
    (!Number.isFinite(percent) || percent < MIN_FEE_PERCENT || percent > 100)
  ) {
    throw new Error(`Pourcentage invalide (entre ${MIN_FEE_PERCENT} et 100).`);
  }
  const admin = createAdminClient();
  await admin
    .from("ticket_tiers")
    .update({
      fee_percent: percent === null ? null : Math.round(percent * 100) / 100,
    })
    .eq("id", tierId);
  revalidatePath("/admin/frais");
}

/**
 * Définit qui supporte les frais d'une catégorie de ticket. `null` remet la
 * catégorie sur le réglage de l'événement. Ne change rien aux paiements déjà
 * encaissés.
 */
export async function setTierFeePayer(tierId: string, payer: FeePayer | null) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  if (payer !== null && payer !== "buyer" && payer !== "organizer") {
    throw new Error("Payeur des frais invalide.");
  }
  const admin = createAdminClient();
  await admin.from("ticket_tiers").update({ fee_payer: payer }).eq("id", tierId);
  revalidatePath("/admin/frais");
}

/**
 * Règle les frais d'un événement. `null` remet l'événement sur le taux global
 * (les catégories de tickets peuvent encore avoir leur propre taux).
 */
export async function setEventFeePercent(
  eventId: string,
  percent: number | null,
) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  if (
    percent !== null &&
    (!Number.isFinite(percent) || percent < MIN_FEE_PERCENT || percent > 100)
  ) {
    throw new Error(`Pourcentage invalide (entre ${MIN_FEE_PERCENT} et 100).`);
  }
  const admin = createAdminClient();
  await admin
    .from("events")
    .update({
      fee_percent: percent === null ? null : Math.round(percent * 100) / 100,
    })
    .eq("id", eventId);
  revalidatePath("/admin/frais");
}

/**
 * Définit qui supporte les frais de service d'un événement : l'acheteur
 * (ajoutés au total payé) ou l'organisateur (retenus sur ses revenus).
 * Ne change rien aux paiements déjà encaissés.
 */
export async function setEventFeePayer(eventId: string, payer: FeePayer) {
  if (!isSupabaseConfigured) return;
  await assertAdmin();
  if (payer !== "buyer" && payer !== "organizer") {
    throw new Error("Payeur des frais invalide.");
  }
  const admin = createAdminClient();
  await admin.from("events").update({ fee_payer: payer }).eq("id", eventId);
  revalidatePath("/admin/frais");
}

/**
 * Déclenche le virement mobile money d'une demande de reversement via DexPay.
 * Le passage en `processing` est atomique (filtré sur `status = requested`)
 * pour qu'un double clic ne puisse pas envoyer l'argent deux fois.
 */
export async function sendPayout(id: string): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;

  const admin = createAdminClient();
  const { data: payout } = await admin
    .from("payouts")
    .update({ status: "processing", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "requested")
    .select("*, organizer:organizers(company_name)")
    .maybeSingle();
  if (!payout) return;

  const row = payout as Payout & { organizer: { company_name: string } | null };

  try {
    const result = await createDexpayPayout({
      amount: row.amount,
      currency: row.currency,
      phone: row.phone,
      provider: row.operator,
      recipientName: row.organizer?.company_name,
      metadata: { payout_id: row.id, organizer_id: row.organizer_id },
    });
    await admin
      .from("payouts")
      .update({
        provider_payout_id: result.id || null,
        provider_reference: result.reference,
        status: result.status === "completed" ? "completed" : "processing",
        completed_at:
          result.status === "completed" ? new Date().toISOString() : null,
        failure_reason: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id);
  } catch (e) {
    await admin
      .from("payouts")
      .update({
        status: "failed",
        failure_reason: e instanceof Error ? e.message : "Erreur inconnue.",
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id);
  }

  revalidatePath("/admin/reversements");
  revalidatePath("/dashboard/reversements");
}

/** Rafraîchit l'état d'un reversement auprès de DexPay. */
export async function refreshPayoutStatus(id: string): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;

  const admin = createAdminClient();
  const { data } = await admin
    .from("payouts")
    .select("id, provider_payout_id, status")
    .eq("id", id)
    .maybeSingle();
  const providerId = (data as Payout | null)?.provider_payout_id;
  if (!providerId) return;

  const result = await getDexpayPayout(providerId);
  if (!result) return;

  const status =
    result.status === "completed"
      ? "completed"
      : result.status === "failed" || result.status === "cancelled"
        ? result.status
        : "processing";

  await admin
    .from("payouts")
    .update({
      status,
      failure_reason: result.failureReason,
      completed_at: status === "completed" ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  revalidatePath("/admin/reversements");
  revalidatePath("/dashboard/reversements");
}

/** Marque un reversement payé à la main (virement fait hors plateforme). */
export async function markPayoutPaid(id: string): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;
  const admin = createAdminClient();
  await admin
    .from("payouts")
    .update({
      status: "completed",
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .neq("status", "completed");
  revalidatePath("/admin/reversements");
  revalidatePath("/dashboard/reversements");
}

/** Annule une demande non envoyée : le montant redevient disponible. */
export async function cancelPayout(id: string): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;
  const admin = createAdminClient();
  await admin
    .from("payouts")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", ["requested", "failed"]);
  revalidatePath("/admin/reversements");
  revalidatePath("/dashboard/reversements");
}

/** Marque un message de contact comme traité (ou le rouvre). */
export async function setContactMessageHandled(
  id: string,
  handled: boolean
): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;
  const admin = createAdminClient();
  await admin.from("contact_messages").update({ handled }).eq("id", id);
  revalidatePath("/admin/messages");
  revalidatePath("/admin");
}

/** Supprime définitivement un message de contact. */
export async function deleteContactMessage(id: string): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;
  const admin = createAdminClient();
  await admin.from("contact_messages").delete().eq("id", id);
  revalidatePath("/admin/messages");
  revalidatePath("/admin");
}

export interface TeamTicketCreated {
  id: string;
  eventId: string;
  eventTitle: string;
  date: string;
  location: string;
  qrToken: string;
  holderName: string;
  ticketType: string;
  designCategory: string;
}

export interface TeamTicketFormState {
  error?: string;
  tickets?: TeamTicketCreated[];
}

const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"]);

/**
 * Génère un ou plusieurs tickets équipe réservés au Super Admin (invisibles côté
 * organisateur, non comptés dans tickets_sold, mais scannables à l'entrée).
 */
export async function createTeamTickets(
  _prev: TeamTicketFormState,
  formData: FormData
): Promise<TeamTicketFormState> {
  const adminId = await assertAdmin();
  if (!isSupabaseConfigured) {
    return { error: "Mode démo : configurez Supabase pour générer des tickets équipe." };
  }

  const eventId = String(formData.get("event_id") ?? "").trim();
  const tierId = String(formData.get("tier_id") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const roleLabel = String(formData.get("role") ?? "").trim().slice(0, 40);
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 30) || null;
  const email = String(formData.get("email") ?? "").trim().slice(0, 120) || null;
  const quantity = Math.min(20, Math.max(1, Number(formData.get("quantity")) || 1));

  if (!eventId) return { error: "Choisissez un événement." };
  if (!name) return { error: "Indiquez le nom du membre de l'équipe." };

  const admin = createAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id, title, starts_at, location, city, ticket_type, tiers:ticket_tiers(id, name)")
    .eq("id", eventId)
    .maybeSingle();
  if (!event) return { error: "Événement introuvable." };

  const ev = event as {
    id: string;
    title: string;
    starts_at: string;
    location: string;
    city: string | null;
    ticket_type: TicketType;
    tiers: Pick<TicketTier, "id" | "name">[] | null;
  };
  const tiers = ev.tiers ?? [];
  const tier = tierId ? tiers.find((t) => t.id === tierId) ?? null : null;
  if (tierId && !tier) return { error: "Catégorie de ticket introuvable." };

  const baseCategory = tier?.name ?? "Équipe";
  const tierName = roleLabel ? `${baseCategory} · ${roleLabel}` : baseCategory;
  const rows = Array.from({ length: quantity }, () => ({
    event_id: eventId,
    user_id: null,
    payment_id: null,
    ticket_type: ev.ticket_type ?? ("gratuit" as const),
    tier_id: tier?.id ?? null,
    tier_name: tierName,
    price: 0,
    holder_name: name,
    holder_email: email,
    holder_phone: phone,
    is_invitation: false,
    is_physical: false,
    is_team: true,
    invited_by: adminId,
  }));

  const { data, error } = await admin
    .from("tickets")
    .insert(rows)
    .select("id, qr_token");
  if (error) {
    if (MISSING_COLUMN_CODES.has(error.code)) {
      return {
        error:
          "Les tickets équipe ne sont pas encore activés : lancez d'abord le SQL de la migration 0027.",
      };
    }
    return { error: error.message };
  }

  revalidatePath("/admin/equipe");
  const location = `${ev.location}${ev.city ? `, ${ev.city}` : ""}`;
  return {
    tickets: ((data ?? []) as { id: string; qr_token: string }[]).map((t) => ({
      id: t.id,
      eventId: ev.id,
      eventTitle: ev.title,
      date: ev.starts_at,
      location,
      qrToken: t.qr_token,
      holderName: name,
      ticketType: tierName,
      designCategory: baseCategory,
    })),
  };
}

/** Annule un ticket équipe encore valide (le QR devient refusé au scanner). */
export async function cancelTeamTicket(ticketId: string): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;
  const admin = createAdminClient();
  await admin
    .from("tickets")
    .update({ status: "cancelled" })
    .eq("id", ticketId)
    .eq("is_team", true)
    .eq("status", "valid");
  revalidatePath("/admin/equipe");
}

/** Supprime définitivement un ticket équipe qui n'a pas encore été scanné. */
export async function deleteTeamTicket(ticketId: string): Promise<void> {
  await assertAdmin();
  if (!isSupabaseConfigured) return;
  const admin = createAdminClient();
  await admin
    .from("tickets")
    .delete()
    .eq("id", ticketId)
    .eq("is_team", true)
    .neq("status", "used");
  revalidatePath("/admin/equipe");
}
