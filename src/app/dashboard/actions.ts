"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured, SUPABASE_URL } from "@/lib/supabase/config";
import { slugify } from "@/lib/slug";
import { normalizeSenegalPhone } from "@/lib/payments/dexpay";
import { getMyPayoutPage } from "@/lib/data/payouts";
import { archiveEvent } from "@/lib/data/event-trash";
import { MIN_PAYOUT_AMOUNT, PAYOUT_OPERATORS } from "@/lib/payments/payout";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { isEventPast } from "@/lib/format";
import type { PayoutOperator, TicketTier, TicketType } from "@/lib/types";
import { categoryKey, type SavedTicketDesign } from "@/lib/tickets/ticket-design";

interface TierInput {
  id?: string;
  name: string;
  price: number;
  capacity: number;
}

function parseTiers(formData: FormData): TierInput[] {
  const raw = String(formData.get("tiers_json") || "");
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as Array<{
      id?: string;
      name?: string;
      price?: number | string;
      capacity?: number | string;
    }>;
    return arr
      .map((t) => ({
        ...(typeof t.id === "string" && t.id.trim() ? { id: t.id.trim() } : {}),
        name: String(t.name ?? "").trim(),
        price:
          t.price === "" || t.price === undefined || t.price === null
            ? Number.NaN
            : Number(t.price),
        capacity:
          t.capacity === "" || t.capacity === undefined || t.capacity === null
            ? Number.NaN
            : Number(t.capacity),
      }))
      .filter((t) => t.name.length > 0);
  } catch {
    return [];
  }
}

function validateTiers(tiers: TierInput[]): string | null {
  if (tiers.length === 0) {
    return "Précisez au moins une catégorie de ticket (ex. Prévente, Classique, VIP).";
  }
  for (const t of tiers) {
    if (t.name.toLowerCase() === "standard") {
      return "Précisez le nom exact de la catégorie (ex. Prévente, Classique, VIP) au lieu de « Standard ».";
    }
    if (!Number.isInteger(t.price) || t.price < 0) {
      return `Précisez un prix valide (en FCFA) pour la catégorie « ${t.name} ».`;
    }
    if (!Number.isInteger(t.capacity) || t.capacity < 1) {
      return `Précisez le nombre de tickets (minimum 1) pour la catégorie « ${t.name} ».`;
    }
  }
  return null;
}

/**
 * Synchronise les catégories de tickets d'un événement via le client
 * service-role (l'appelant a déjà été authentifié comme gestionnaire).
 * Met à jour en place les catégories existantes (même nom) afin de préserver
 * leur identifiant (`tier_id`), leur compteur `sold` et les réglages de frais
 * admin (`fee_percent`, `fee_payer`). Insère les nouvelles et supprime
 * uniquement celles retirées.
 */
async function syncTiers(
  eventId: string,
  tiers: TierInput[],
): Promise<string | null> {
  const admin = createAdminClient();
  const { data: previous, error } = await admin
    .from("ticket_tiers")
    .select("id, name, price, capacity, position")
    .eq("event_id", eventId)
    .order("position");
  if (error) return error.message;

  type ExistingTier = {
    id: string;
    name: string;
    price: number;
    capacity: number;
    position: number;
  };
  const existingById = new Map<string, ExistingTier>();
  const existingByName = new Map<string, ExistingTier[]>();
  for (const t of (previous as ExistingTier[] | null) ?? []) {
    existingById.set(t.id, t);
    const key = String(t.name).trim().toLowerCase();
    const list = existingByName.get(key) ?? [];
    list.push(t);
    existingByName.set(key, list);
  }

  const keptIds = new Set<string>();
  const toInsert: {
    event_id: string;
    name: string;
    price: number;
    capacity: number;
    position: number;
  }[] = [];

  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    let existing: ExistingTier | undefined;
    if (t.id && existingById.has(t.id) && !keptIds.has(t.id)) {
      existing = existingById.get(t.id);
    } else {
      const candidates = existingByName.get(t.name.toLowerCase());
      while (candidates && candidates.length > 0) {
        const candidate = candidates.shift()!;
        if (!keptIds.has(candidate.id)) {
          existing = candidate;
          break;
        }
      }
    }
    if (existing) {
      keptIds.add(existing.id);
      if (
        existing.name !== t.name ||
        existing.price !== t.price ||
        existing.capacity !== t.capacity ||
        existing.position !== i
      ) {
        const { error: updateErr } = await admin
          .from("ticket_tiers")
          .update({
            name: t.name,
            price: t.price,
            capacity: t.capacity,
            position: i,
          })
          .eq("id", existing.id);
        if (updateErr) return updateErr.message;
      }
    } else {
      toInsert.push({
        event_id: eventId,
        name: t.name,
        price: t.price,
        capacity: t.capacity,
        position: i,
      });
    }
  }

  const removedIds = ((previous as ExistingTier[] | null) ?? [])
    .map((t) => t.id)
    .filter((id) => !keptIds.has(id));
  if (removedIds.length > 0) {
    const { error: delErr } = await admin
      .from("ticket_tiers")
      .delete()
      .in("id", removedIds);
    if (delErr) return delErr.message;
  }

  if (toInsert.length > 0) {
    const { error: insErr } = await admin.from("ticket_tiers").insert(toInsert);
    if (insErr) return insErr.message;
  }

  return null;
}

export interface EventFormState {
  error?: string;
  success?: boolean;
}

/** Ensure the current user has an organizer record; returns its id. */
async function ensureOrganizer(): Promise<{ id: string; userId: string } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: existing } = await supabase
    .from("organizers")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (existing) return { id: existing.id, userId: user.id };

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .maybeSingle();

  const { data: created } = await supabase
    .from("organizers")
    .insert({ user_id: user.id, company_name: profile?.full_name || "Organisateur" })
    .select("id")
    .single();

  // Promote the user to organizer role if needed.
  await supabase.from("profiles").update({ role: "organizer" }).eq("id", user.id);

  return created ? { id: created.id, userId: user.id } : null;
}

/**
 * Jauge « marketing » affichée au public : entier 0–100, ou null si le champ
 * est laissé vide (aucune jauge affichée).
 */
function parseFillPercent(formData: FormData): number | null {
  const raw = String(formData.get("display_fill_percent") || "").trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Vrai si l'erreur vient de la colonne `display_fill_percent` absente : la
 * migration 0010 n'est pas encore appliquée, on réessaie sans ce champ pour ne
 * pas bloquer la création/modification d'événements.
 */
function isMissingFillColumn(message: string): boolean {
  return message.includes("display_fill_percent");
}

function withoutFillPercent<T extends { display_fill_percent: number | null }>(
  values: T,
): Omit<T, "display_fill_percent"> {
  const copy = { ...values };
  delete (copy as { display_fill_percent?: number | null }).display_fill_percent;
  return copy;
}

function parseEvent(formData: FormData) {
  const date = String(formData.get("date"));
  const time = String(formData.get("time") || "20:00");
  const startsAt = new Date(`${date}T${time}`);
  const endTime = String(formData.get("end_time") || "");
  let endsAt: Date | null = endTime ? new Date(`${date}T${endTime}`) : null;
  // Une fin antérieure au début signifie que l'événement se termine après minuit.
  if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
    endsAt = new Date(endsAt.getTime() + 86_400_000);
  }
  return {
    title: String(formData.get("title")).trim(),
    description: String(formData.get("description") || ""),
    banner_url: String(formData.get("banner_url") || "") || null,
    category_id: String(formData.get("category_id") || "") || null,
    location: String(formData.get("location")).trim(),
    city: String(formData.get("city") || "") || null,
    starts_at: startsAt.toISOString(),
    ends_at: endsAt ? endsAt.toISOString() : null,
    capacity: Number(formData.get("capacity") || 0),
    price: Number(formData.get("price") || 0),
    ticket_type: String(formData.get("ticket_type") || "standard") as TicketType,
    status: String(formData.get("status") || "pending"),
    display_fill_percent: parseFillPercent(formData),
  };
}

export async function createEvent(
  _prev: EventFormState,
  formData: FormData
): Promise<EventFormState> {
  if (!isSupabaseConfigured) {
    return {
      error:
        "Mode démo : configurez Supabase pour enregistrer réellement vos événements.",
    };
  }
  const organizer = await ensureOrganizer();
  if (!organizer) return { error: "Vous devez être connecté." };

  const values = parseEvent(formData);
  if (!values.title || !values.location) {
    return { error: "Le titre et le lieu sont obligatoires." };
  }

  const tiers = parseTiers(formData);
  const tiersValidationError = validateTiers(tiers);
  if (tiersValidationError) return { error: tiersValidationError };
  values.price = Math.min(...tiers.map((t) => t.price));
  values.capacity = tiers.reduce((s, t) => s + t.capacity, 0);
  values.ticket_type = tiers.every((t) => t.price === 0)
    ? "gratuit"
    : "standard";

  const supabase = await createClient();
  const row = {
    ...values,
    slug: slugify(values.title),
    organizer_id: organizer.id,
  };
  let { data: created, error } = await supabase
    .from("events")
    .insert(row)
    .select("id")
    .single();
  if (error && isMissingFillColumn(error.message)) {
    ({ data: created, error } = await supabase
      .from("events")
      .insert(withoutFillPercent(row))
      .select("id")
      .single());
  }
  if (error || !created) return { error: error?.message ?? "Erreur." };

  const tierError = await syncTiers(created.id, tiers);
  if (tierError) return { error: tierError };

  revalidatePath("/dashboard/evenements");
  return { success: true };
}

export async function updateEvent(
  id: string,
  _prev: EventFormState,
  formData: FormData
): Promise<EventFormState> {
  if (!isSupabaseConfigured) {
    return { error: "Mode démo : configurez Supabase." };
  }
  if (!(await canManageEvent(id))) {
    return { error: "Action non autorisée." };
  }

  const values = parseEvent(formData);
  const tiers = parseTiers(formData);
  const tiersValidationError = validateTiers(tiers);
  if (tiersValidationError) return { error: tiersValidationError };
  values.price = Math.min(...tiers.map((t) => t.price));
  values.capacity = tiers.reduce((s, t) => s + t.capacity, 0);
  values.ticket_type = tiers.every((t) => t.price === 0)
    ? "gratuit"
    : "standard";

  // Client service-role : un co-organisateur n'est pas propriétaire, le RLS
  // « events » bloquerait sa mise à jour. L'accès est déjà vérifié ci-dessus.
  const admin = createAdminClient();
  let { error } = await admin.from("events").update(values).eq("id", id);
  if (error && isMissingFillColumn(error.message)) {
    ({ error } = await admin
      .from("events")
      .update(withoutFillPercent(values))
      .eq("id", id));
  }
  if (error) return { error: error.message };

  const tierError = await syncTiers(id, tiers);
  if (tierError) return { error: tierError };

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/evenements");
  revalidatePath(`/dashboard/evenements/${id}/modifier`);
  revalidatePath("/evenements");
  return { success: true };
}

export async function deleteEvent(id: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  // Seul le propriétaire (ou l'admin) peut supprimer, pas un co-organisateur.
  if (!(await canOwnEvent(id))) return;
  // Archivé avant suppression : l'administrateur peut le restaurer depuis la
  // corbeille si l'organisateur s'est trompé.
  await archiveEvent(id, null);
  const admin = createAdminClient();
  await admin.from("events").delete().eq("id", id);
  revalidatePath("/dashboard/evenements");
}

// -- Contrôleurs d'événement ---------------------------------------------------

export interface ControllerFormState {
  error?: string;
  success?: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Vrai si l'utilisateur courant possède l'événement (ou est admin). */
async function canOwnEvent(eventId: string): Promise<boolean> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return false;

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.role === "admin") return true;

  const { data: organizer } = await admin
    .from("organizers")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (!organizer) return false;

  const { data: event } = await admin
    .from("events")
    .select("organizer_id")
    .eq("id", eventId)
    .maybeSingle();
  return Boolean(event && event.organizer_id === organizer.id);
}

/**
 * Vrai si l'utilisateur courant peut gérer l'événement : propriétaire, admin,
 * ou co-organisateur (par email). Ne donne pas accès aux revenus.
 */
async function canManageEvent(eventId: string): Promise<boolean> {
  if (await canOwnEvent(eventId)) return true;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) return false;

  const admin = createAdminClient();
  const { data: collab } = await admin
    .from("event_collaborators")
    .select("id")
    .eq("event_id", eventId)
    .ilike("email", user.email)
    .maybeSingle();
  return Boolean(collab);
}

export async function addController(
  eventId: string,
  _prev: ControllerFormState,
  formData: FormData
): Promise<ControllerFormState> {
  if (!isSupabaseConfigured) return { error: "Mode démo : configurez Supabase." };

  const email = String(formData.get("email") || "")
    .trim()
    .toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: "Adresse email invalide." };

  if (!(await canManageEvent(eventId))) {
    return { error: "Action non autorisée." };
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("event_controllers")
    .upsert({ event_id: eventId, email }, { onConflict: "event_id,email" });
  if (error) return { error: error.message };

  revalidatePath(`/dashboard/evenements/${eventId}/controleurs`);
  return { success: true };
}

export async function removeController(
  eventId: string,
  controllerId: string
): Promise<void> {
  if (!isSupabaseConfigured) return;
  if (!(await canManageEvent(eventId))) return;
  const admin = createAdminClient();
  await admin.from("event_controllers").delete().eq("id", controllerId);
  revalidatePath(`/dashboard/evenements/${eventId}/controleurs`);
}

// -- Co-organisateurs d'événement ---------------------------------------------

export interface CollaboratorFormState {
  error?: string;
  success?: boolean;
}

export async function addCollaborator(
  eventId: string,
  _prev: CollaboratorFormState,
  formData: FormData
): Promise<CollaboratorFormState> {
  if (!isSupabaseConfigured) return { error: "Mode démo : configurez Supabase." };

  const email = String(formData.get("email") || "")
    .trim()
    .toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: "Adresse email invalide." };

  // Seul le propriétaire (ou l'admin) peut ajouter un co-organisateur.
  if (!(await canOwnEvent(eventId))) {
    return { error: "Action non autorisée." };
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("event_collaborators")
    .upsert({ event_id: eventId, email }, { onConflict: "event_id,email" });
  if (error) return { error: error.message };

  revalidatePath(`/dashboard/evenements/${eventId}/co-organisateurs`);
  return { success: true };
}

export async function removeCollaborator(
  eventId: string,
  collaboratorId: string
): Promise<void> {
  if (!isSupabaseConfigured) return;
  if (!(await canOwnEvent(eventId))) return;
  const admin = createAdminClient();
  await admin.from("event_collaborators").delete().eq("id", collaboratorId);
  revalidatePath(`/dashboard/evenements/${eventId}/co-organisateurs`);
}

/** Organisateur (propriétaire) de l'utilisateur connecté, sinon null. */
async function currentOrganizerId(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from("organizers")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();
  return data?.id ?? null;
}

export interface PayoutFormState {
  error?: string;
  success?: string;
}

/** Enregistre le compte mobile money sur lequel l'organisateur sera reversé. */
export async function savePayoutAccount(
  _prev: PayoutFormState,
  formData: FormData
): Promise<PayoutFormState> {
  if (!isSupabaseConfigured) return { error: "Mode démonstration." };
  const organizerId = await currentOrganizerId();
  if (!organizerId) return { error: "Compte organisateur introuvable." };

  const operator = String(formData.get("operator") || "");
  if (!PAYOUT_OPERATORS.includes(operator as PayoutOperator)) {
    return { error: "Choisissez Wave ou Orange Money." };
  }
  const phone = normalizeSenegalPhone(String(formData.get("phone") || ""));
  if (!phone) return { error: "Numéro invalide (9 chiffres)." };

  const admin = createAdminClient();
  const { error } = await admin
    .from("organizers")
    .update({ payout_phone: phone, payout_operator: operator })
    .eq("id", organizerId);
  if (error) return { error: error.message };

  revalidatePath("/dashboard/reversements");
  return { success: "Compte de reversement enregistré." };
}

/**
 * Demande de reversement. Le montant est plafonné côté serveur au solde
 * réellement disponible (revenus − commission − reversements déjà pris).
 */
export async function requestPayout(
  _prev: PayoutFormState,
  formData: FormData
): Promise<PayoutFormState> {
  if (!isSupabaseConfigured) return { error: "Mode démonstration." };
  const organizerId = await currentOrganizerId();
  if (!organizerId) return { error: "Compte organisateur introuvable." };

  const { organizer, balance } = await getMyPayoutPage();
  if (!organizer?.payout_phone || !organizer.payout_operator) {
    return { error: "Enregistrez d'abord votre numéro de reversement." };
  }

  const amount = Math.floor(Number(formData.get("amount")) || 0);
  if (amount < MIN_PAYOUT_AMOUNT) {
    return { error: `Montant minimum : ${MIN_PAYOUT_AMOUNT} FCFA.` };
  }
  if (amount > balance.available) {
    return { error: `Solde disponible insuffisant (${balance.available} FCFA).` };
  }

  const admin = createAdminClient();
  const { error } = await admin.from("payouts").insert({
    organizer_id: organizerId,
    amount,
    operator: organizer.payout_operator,
    phone: organizer.payout_phone,
    status: "requested",
  });
  if (error) return { error: error.message };

  revalidatePath("/dashboard/reversements");
  revalidatePath("/admin/reversements");
  return { success: "Demande envoyée. Le virement part dès validation." };
}

export interface InvitationTicket {
  id: string;
  qrToken: string;
  holderName: string;
  ticketType: string;
}

export interface InvitationFormState {
  error?: string;
  tickets?: InvitationTicket[];
}

const MAX_INVITATIONS_PER_BATCH = 20;
const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"]);

/**
 * Génère des billets gratuits (invités, presse) sans paiement. Réservé au
 * propriétaire, aux co-organisateurs et à l'admin. Ces billets passent au
 * scanner comme les autres mais ne comptent ni dans les ventes ni dans les
 * revenus.
 */
export async function createInvitations(
  eventId: string,
  _prev: InvitationFormState,
  formData: FormData
): Promise<InvitationFormState> {
  if (!isSupabaseConfigured) return { error: "Mode démo : configurez Supabase." };
  if (!(await canManageEvent(eventId))) return { error: "Action non autorisée." };

  const name = String(formData.get("name") || "")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length < 2) return { error: "Indiquez le nom de l'invité." };
  if (name.length > 80) return { error: "Nom trop long (80 caractères max)." };

  const rawPhone = String(formData.get("phone") || "").trim();
  let phone: string | null = null;
  if (rawPhone) {
    const local = normalizeSenegalPhone(rawPhone);
    if (!local) return { error: "Numéro de téléphone invalide (9 chiffres)." };
    phone = `+221${local}`;
  }

  const email = String(formData.get("email") || "")
    .trim()
    .toLowerCase();
  if (email && !EMAIL_RE.test(email)) return { error: "Adresse email invalide." };

  const quantity = Number(formData.get("quantity") || 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_INVITATIONS_PER_BATCH) {
    return { error: `Nombre de billets : entre 1 et ${MAX_INVITATIONS_PER_BATCH}.` };
  }

  const admin = createAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id, starts_at, ends_at, ticket_type, tiers:ticket_tiers(id, name)")
    .eq("id", eventId)
    .maybeSingle();
  if (!event) return { error: "Événement introuvable." };
  if (isEventPast(event)) return { error: "Cet événement est terminé." };

  const tiers = (event.tiers ?? []) as Pick<TicketTier, "id" | "name">[];
  const tierId = String(formData.get("tier_id") || "");
  const tier = tiers.find((t) => t.id === tierId) ?? null;
  let tierName: string | null = tier?.name ?? null;
  if (tiers.length > 0) {
    if (!tier) return { error: "Choisissez une catégorie de ticket." };
  } else {
    const customCategory = String(formData.get("category_name") || "")
      .replace(/\s+/g, " ")
      .trim();
    if (customCategory.length < 2 || customCategory.length > 40) {
      return { error: "Précisez la catégorie de ticket (2 à 40 caractères)." };
    }
    if (customCategory.toLowerCase() === "standard") {
      return {
        error:
          "Précisez le nom exact de la catégorie (ex. VIP, Presse, Invité) au lieu de « Standard ».",
      };
    }
    tierName = customCategory;
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const ticketType = event.ticket_type as TicketType;
  const rows = Array.from({ length: quantity }, () => ({
    event_id: eventId,
    user_id: null,
    payment_id: null,
    ticket_type: ticketType,
    tier_id: tier?.id ?? null,
    tier_name: tierName,
    price: 0,
    holder_name: name,
    holder_email: email || null,
    holder_phone: phone,
    is_invitation: true,
    invited_by: user?.id ?? null,
  }));

  const { data, error } = await admin
    .from("tickets")
    .insert(rows)
    .select("id, qr_token");
  if (error) {
    if (MISSING_COLUMN_CODES.has(error.code)) {
      return {
        error:
          "Les invitations ne sont pas encore activées : lancez d'abord le SQL de la migration 0021.",
      };
    }
    return { error: error.message };
  }

  revalidatePath(`/dashboard/evenements/${eventId}/invitations`);
  revalidatePath(`/dashboard/evenements/${eventId}/participants`);
  const label = `Invitation · ${tierName ?? TICKET_TYPE_LABELS[ticketType]}`;
  return {
    tickets: ((data ?? []) as { id: string; qr_token: string }[]).map((t) => ({
      id: t.id,
      qrToken: t.qr_token,
      holderName: name,
      ticketType: label,
    })),
  };
}

/** Annule une invitation encore valide (le QR devient refusé au scanner). */
export async function cancelInvitation(
  eventId: string,
  ticketId: string
): Promise<void> {
  if (!isSupabaseConfigured) return;
  if (!(await canManageEvent(eventId))) return;
  const admin = createAdminClient();
  await admin
    .from("tickets")
    .update({ status: "cancelled" })
    .eq("id", ticketId)
    .eq("event_id", eventId)
    .eq("is_invitation", true)
    .eq("status", "valid");
  revalidatePath(`/dashboard/evenements/${eventId}/invitations`);
  revalidatePath(`/dashboard/evenements/${eventId}/participants`);
}

export interface PhysicalBatchFormState {
  error?: string;
  success?: string;
  batchId?: string;
}

export interface PrintableTicket {
  number: number;
  qrToken: string;
  status: string;
}

const MAX_PHYSICAL_PER_BATCH = 1000;
const INSERT_CHUNK = 500;
const READ_PAGE = 1000;

type PhysicalCategory =
  | { error: string }
  | {
      tier: Pick<TicketTier, "id" | "name" | "price"> | null;
      name: string | null;
      price: number;
      custom: boolean;
    };

/**
 * Catégorie d'un lot papier, lue depuis le champ `category` :
 *   tier:<id>    catégorie vendue en ligne
 *   phys:<lotId> catégorie papier déjà utilisée sur un lot précédent
 *   new          nouvelle catégorie papier (`new_name`, `new_price`)
 */
async function resolvePhysicalCategory(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
  tiers: Pick<TicketTier, "id" | "name" | "price">[],
  formData: FormData
): Promise<PhysicalCategory> {
  const value = String(formData.get("category") || "");

  if (value.startsWith("tier:")) {
    const tier = tiers.find((t) => t.id === value.slice(5));
    if (!tier) return { error: "Catégorie introuvable." };
    return { tier, name: tier.name, price: tier.price, custom: false };
  }

  if (value.startsWith("phys:")) {
    const { data } = await admin
      .from("ticket_print_batches")
      .select("tier_name, price")
      .eq("id", value.slice(5))
      .eq("event_id", eventId)
      .maybeSingle();
    if (!data?.tier_name) return { error: "Catégorie introuvable." };
    return { tier: null, name: data.tier_name, price: data.price ?? 0, custom: true };
  }

  if (value === "new") {
    const name = String(formData.get("new_name") || "")
      .replace(/\s+/g, " ")
      .trim();
    if (name.length < 2 || name.length > 40) {
      return { error: "Nom de la catégorie : entre 2 et 40 caractères." };
    }
    if (name.toLowerCase() === "standard") {
      return {
        error:
          "Précisez le nom exact de la catégorie (ex. Prévente, Classique, VIP) au lieu de « Standard ».",
      };
    }
    const rawPrice = String(formData.get("new_price") || "0").replace(/\s/g, "");
    const price = Number(rawPrice);
    if (!Number.isInteger(price) || price < 0 || price > 10_000_000) {
      return { error: "Prix de la catégorie invalide." };
    }
    return { tier: null, name, price, custom: true };
  }

  return { error: "Précisez une catégorie de ticket." };
}

/**
 * Génère un lot de billets physiques : des QR codes numérotés, créés à
 * l'avance pour être imprimés sur des tickets papier vendus hors plateforme.
 * La numérotation continue d'un lot à l'autre pour un même événement.
 */
export async function createPhysicalBatch(
  eventId: string,
  _prev: PhysicalBatchFormState,
  formData: FormData
): Promise<PhysicalBatchFormState> {
  if (!isSupabaseConfigured) return { error: "Mode démo : configurez Supabase." };
  if (!(await canManageEvent(eventId))) return { error: "Action non autorisée." };

  const quantity = Number(formData.get("quantity") || 0);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PHYSICAL_PER_BATCH) {
    return { error: `Nombre de billets : entre 1 et ${MAX_PHYSICAL_PER_BATCH} par lot.` };
  }
  const label =
    String(formData.get("label") || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60) || null;

  const admin = createAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id, starts_at, ends_at, price, ticket_type, tiers:ticket_tiers(id, name, price)")
    .eq("id", eventId)
    .maybeSingle();
  if (!event) return { error: "Événement introuvable." };
  if (isEventPast(event)) return { error: "Cet événement est terminé." };

  const tiers = (event.tiers ?? []) as Pick<TicketTier, "id" | "name" | "price">[];
  const category = await resolvePhysicalCategory(admin, eventId, tiers, formData);
  if ("error" in category) return { error: category.error };
  const tier = category.tier;

  const { data: last, error: lastError } = await admin
    .from("ticket_print_batches")
    .select("first_number, quantity")
    .eq("event_id", eventId)
    .order("first_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lastError) {
    return {
      error:
        "Les billets physiques ne sont pas encore activés : lancez d'abord le SQL de la migration 0022.",
    };
  }
  const firstNumber = last ? last.first_number + last.quantity : 1;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const batchRow = {
    event_id: eventId,
    tier_id: tier?.id ?? null,
    tier_name: category.name,
    label,
    quantity,
    first_number: firstNumber,
    created_by: user?.id ?? null,
  };
  let { data: batch, error: batchError } = await admin
    .from("ticket_print_batches")
    .insert({ ...batchRow, price: category.price })
    .select("id")
    .single();
  if (batchError && MISSING_COLUMN_CODES.has(batchError.code)) {
    if (category.custom) {
      return {
        error:
          "Les catégories papier ne sont pas encore activées : lancez d'abord le SQL de la migration 0023.",
      };
    }
    ({ data: batch, error: batchError } = await admin
      .from("ticket_print_batches")
      .insert(batchRow)
      .select("id")
      .single());
  }
  if (batchError || !batch) return { error: batchError?.message ?? "Création impossible." };
  const batchId = batch.id as string;

  const ticketType = event.ticket_type as TicketType;
  const rows = Array.from({ length: quantity }, (_, i) => {
    const number = firstNumber + i;
    return {
      event_id: eventId,
      user_id: null,
      payment_id: null,
      ticket_type: ticketType,
      tier_id: tier?.id ?? null,
      tier_name: category.name,
      price: 0,
      holder_name: `Billet physique N° ${String(number).padStart(4, "0")}`,
      is_physical: true,
      print_batch_id: batchId,
      print_number: number,
    };
  });

  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { error } = await admin.from("tickets").insert(rows.slice(i, i + INSERT_CHUNK));
    if (error) {
      // Lot incomplet : on supprime tout pour garder une numérotation propre.
      await admin.from("tickets").delete().eq("print_batch_id", batchId);
      await admin.from("ticket_print_batches").delete().eq("id", batchId);
      return { error: error.message };
    }
  }

  revalidatePath(`/dashboard/evenements/${eventId}/billets-physiques`);
  return {
    success: `${quantity} billet${quantity > 1 ? "s" : ""} généré${quantity > 1 ? "s" : ""} (N° ${firstNumber} à ${firstNumber + quantity - 1}).`,
    batchId,
  };
}

/** QR codes d'un lot (numéro + jeton) pour l'impression PDF / l'export CSV. */
export async function getPhysicalBatchTickets(
  eventId: string,
  batchId: string
): Promise<{ error?: string; tickets?: PrintableTicket[] }> {
  if (!isSupabaseConfigured) return { error: "Mode démo : configurez Supabase." };
  if (!(await canManageEvent(eventId))) return { error: "Action non autorisée." };

  const admin = createAdminClient();
  const tickets: PrintableTicket[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await admin
      .from("tickets")
      .select("print_number, qr_token, status")
      .eq("event_id", eventId)
      .eq("print_batch_id", batchId)
      .order("print_number")
      .range(from, from + READ_PAGE - 1);
    if (error) return { error: error.message };
    const page = (data ?? []) as { print_number: number; qr_token: string; status: string }[];
    tickets.push(
      ...page.map((t) => ({ number: t.print_number, qrToken: t.qr_token, status: t.status }))
    );
    if (page.length < READ_PAGE) break;
  }
  return { tickets };
}

/**
 * Annule les billets encore valides d'un lot (lot perdu, volé ou invendu) :
 * ils seront refusés au scanner. Les billets déjà entrés ne changent pas.
 */
export async function cancelPhysicalBatch(eventId: string, batchId: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  if (!(await canManageEvent(eventId))) return;
  const admin = createAdminClient();
  await admin
    .from("tickets")
    .update({ status: "cancelled" })
    .eq("event_id", eventId)
    .eq("print_batch_id", batchId)
    .eq("is_physical", true)
    .eq("status", "valid");
  revalidatePath(`/dashboard/evenements/${eventId}/billets-physiques`);
}

/**
 * Supprime définitivement un lot et ses QR codes (erreur de saisie, lot à refaire).
 * Refusé dès qu'un billet du lot a été scanné à l'entrée : il faut alors l'annuler.
 * Le prochain lot reprend la numérotation après le plus grand numéro restant.
 */
export async function deletePhysicalBatch(
  eventId: string,
  batchId: string
): Promise<{ error?: string }> {
  if (!isSupabaseConfigured) return { error: "Mode démo : configurez Supabase." };
  if (!(await canManageEvent(eventId))) return { error: "Action non autorisée." };
  const admin = createAdminClient();

  const { data: batch } = await admin
    .from("ticket_print_batches")
    .select("id")
    .eq("id", batchId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (!batch) return { error: "Lot introuvable." };

  const { count, error: countError } = await admin
    .from("tickets")
    .select("id", { count: "exact", head: true })
    .eq("print_batch_id", batchId)
    .eq("status", "used");
  if (countError) return { error: countError.message };
  if (count) {
    return {
      error: `Impossible : ${count} billet${count > 1 ? "s" : ""} de ce lot ${count > 1 ? "sont déjà entrés" : "est déjà entré"}. Utilisez « Annuler le lot ».`,
    };
  }

  const { error: ticketsError } = await admin
    .from("tickets")
    .delete()
    .eq("event_id", eventId)
    .eq("print_batch_id", batchId)
    .eq("is_physical", true);
  if (ticketsError) return { error: ticketsError.message };
  const { error } = await admin.from("ticket_print_batches").delete().eq("id", batchId);
  if (error) return { error: error.message };

  revalidatePath(`/dashboard/evenements/${eventId}/billets-physiques`);
  return {};
}

const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205"]);
const unit = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

/**
 * Enregistre le design de billet d'une catégorie : il sert aux billets papier
 * et s'affiche sur les billets numériques de la même catégorie.
 */
export async function saveTicketDesign(
  eventId: string,
  category: string,
  design: SavedTicketDesign
): Promise<{ error?: string }> {
  if (!isSupabaseConfigured) return { error: "Mode démo : configurez Supabase." };
  if (!(await canManageEvent(eventId))) return { error: "Action non autorisée." };

  const key = categoryKey(category);
  const imagePrefix = `${SUPABASE_URL}/storage/v1/object/public/event-images/`;
  const { qr, number } = design;
  if (
    !key ||
    typeof design.imageUrl !== "string" ||
    !design.imageUrl.startsWith(imagePrefix) ||
    !(design.widthMm > 0 && design.widthMm <= 300) ||
    !(design.heightMm > 0 && design.heightMm <= 300) ||
    !qr || !unit(qr.x) || !unit(qr.y) || !unit(qr.size) ||
    !number || !unit(number.x) || !unit(number.y) ||
    !(number.sizePt >= 4 && number.sizePt <= 40)
  ) {
    return { error: "Design invalide." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await createAdminClient()
    .from("ticket_designs")
    .upsert(
      {
        event_id: eventId,
        category: key,
        image_url: design.imageUrl,
        width_mm: design.widthMm,
        height_mm: design.heightMm,
        qr: { x: qr.x, y: qr.y, size: qr.size },
        number: {
          show: Boolean(number.show),
          x: number.x,
          y: number.y,
          sizePt: number.sizePt,
          light: Boolean(number.light),
        },
        updated_by: user?.id ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "event_id,category" }
    );
  if (error) {
    return {
      error: MISSING_TABLE_CODES.has(error.code)
        ? "Design non enregistré pour les billets numériques (migration 0024 à lancer)."
        : error.message,
    };
  }
  await revalidateTicketDesignPaths(eventId);
  return {};
}

export async function deleteTicketDesign(eventId: string, category: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  if (!(await canManageEvent(eventId))) return;
  await createAdminClient()
    .from("ticket_designs")
    .delete()
    .eq("event_id", eventId)
    .eq("category", categoryKey(category));
  await revalidateTicketDesignPaths(eventId);
}

async function revalidateTicketDesignPaths(eventId: string): Promise<void> {
  revalidatePath(`/dashboard/evenements/${eventId}/billets-physiques`);
  revalidatePath("/dashboard/tickets");
  revalidatePath("/admin/equipe");
  revalidatePath("/admin/tickets");
  revalidatePath("/profil");
  revalidatePath("/paiement/confirmation");
  const { data: ev } = await createAdminClient()
    .from("events")
    .select("slug")
    .eq("id", eventId)
    .maybeSingle();
  const slug = (ev as { slug?: string } | null)?.slug;
  if (slug) {
    revalidatePath(`/evenements/${slug}`);
    revalidatePath(`/evenements/${slug}/achat`);
  }
}
