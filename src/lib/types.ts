/**
 * Domain types for kaypass.
 * These mirror the Supabase schema in `supabase/migrations`.
 */

export type UserRole = "participant" | "organizer" | "admin";

export type EventStatus = "draft" | "pending" | "published" | "rejected" | "cancelled";

export type TicketType = "standard" | "vip" | "gratuit";

export type TicketStatus = "valid" | "used" | "cancelled" | "refunded";

export type PaymentStatus = "pending" | "paid" | "failed" | "refunded";

export type PaymentProvider = "wave" | "orange_money" | "dexpay";

export interface Category {
  id: string;
  slug: string;
  name: string;
  icon: string | null;
  created_at: string;
}

export interface Profile {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  avatar_url: string | null;
  role: UserRole;
  created_at: string;
}

export interface Organizer {
  id: string;
  user_id: string;
  company_name: string;
  description: string | null;
  logo_url: string | null;
  verified: boolean;
  disabled: boolean;
  /** Numéro mobile money (9 chiffres) sur lequel l'organisateur est reversé. */
  payout_phone?: string | null;
  payout_operator?: PayoutOperator | null;
  created_at: string;
}

export type PayoutOperator = "wave" | "orange_money";

export type PayoutStatus =
  | "requested"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled";

export interface Payout {
  id: string;
  organizer_id: string;
  amount: number;
  currency: string;
  operator: PayoutOperator;
  phone: string;
  status: PayoutStatus;
  provider_payout_id: string | null;
  provider_reference: string | null;
  failure_reason: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TicketTier {
  id: string;
  event_id: string;
  name: string;
  price: number;
  capacity: number;
  sold: number;
  position: number;
  /**
   * Frais de service propres à cette catégorie (0–100). `null` = la
   * catégorie suit le pourcentage global de la plateforme. Réglé par l'admin.
   */
  fee_percent?: number | null;
  /**
   * Qui supporte les frais de cette catégorie. `null` = la catégorie suit
   * `Event.fee_payer`. Réglé par l'admin.
   */
  fee_payer?: FeePayer | null;
  created_at: string;
}

export interface Event {
  id: string;
  slug: string;
  organizer_id: string;
  title: string;
  description: string | null;
  banner_url: string | null;
  category_id: string | null;
  category?: Category | null;
  location: string;
  city: string | null;
  starts_at: string;
  ends_at: string | null;
  capacity: number;
  price: number;
  ticket_type: TicketType;
  status: EventStatus;
  tickets_sold: number;
  /** Taux de commission plateforme par événement (0–1). Défaut : 0.10. */
  commission_rate?: number;
  /**
   * Frais de service propres à cet événement (0–100). `null` = l'événement
   * suit le taux global. Une catégorie de ticket peut encore l'affiner.
   */
  fee_percent?: number | null;
  /**
   * Qui supporte les frais de service de cet événement. `buyer` (défaut) :
   * ajoutés au total payé par l'acheteur. `organizer` : l'acheteur paie le
   * prix affiché et les frais sont retenus sur les revenus de l'organisateur.
   */
  fee_payer?: FeePayer;
  /**
   * Jauge de remplissage affichée au public (0–100). Choisie par
   * l'organisateur, indépendante des ventes réelles. `null` = rien d'affiché.
   */
  display_fill_percent?: number | null;
  created_at: string;
  tiers?: TicketTier[];
}

export interface Ticket {
  id: string;
  event_id: string;
  user_id: string | null;
  payment_id: string | null;
  ticket_type: TicketType;
  tier_id: string | null;
  tier_name: string | null;
  price: number;
  qr_token: string;
  status: TicketStatus;
  holder_name: string | null;
  holder_email: string | null;
  holder_phone?: string | null;
  is_invitation?: boolean;
  invited_by?: string | null;
  is_physical?: boolean;
  is_team?: boolean;
  print_batch_id?: string | null;
  print_number?: number | null;
  created_at: string;
  event?: Event;
}

export interface Payment {
  id: string;
  user_id: string | null;
  event_id: string;
  amount: number;
  currency: string;
  provider: PaymentProvider;
  status: PaymentStatus;
  provider_reference: string | null;
  quantity: number;
  ticket_type: TicketType;
  tier_id: string | null;
  tier_name: string | null;
  guest_email: string | null;
  guest_name: string | null;
  promo_code_id: string | null;
  promo_code: string | null;
  discount: number;
  /** Frais de service de la plateforme sur ce paiement. */
  service_fee?: number;
  /** Qui a supporté ces frais, figé au moment de l'achat. */
  fee_paid_by?: FeePayer;
  /** Numéro saisi par l'acheteur lors de l'achat (+221…). */
  customer_phone?: string | null;
  created_at: string;
}

/** Partie qui supporte les frais de service d'un événement. */
export type FeePayer = "buyer" | "organizer";

export type DiscountType = "percent" | "amount";

/** Code de vente attribué à un collaborateur / ambassadeur (créé par l'admin). */
export interface PromoCode {
  id: string;
  /** `null` = code valable sur tous les événements. */
  event_id: string | null;
  code: string;
  owner_name: string;
  discount_type: DiscountType;
  /** Pourcentage (0–100) ou montant fixe en FCFA. `0` = simple suivi. */
  discount_value: number;
  active: boolean;
  created_at: string;
}

export interface Scan {
  id: string;
  ticket_id: string;
  scanned_by: string | null;
  result: "valid" | "already_used" | "invalid";
  created_at: string;
}

export interface EventController {
  id: string;
  event_id: string;
  email: string;
  created_at: string;
}

export interface EventCollaborator {
  id: string;
  event_id: string;
  email: string;
  created_at: string;
}

export interface TicketPrintBatch {
  id: string;
  event_id: string;
  tier_id: string | null;
  tier_name: string | null;
  label: string | null;
  price?: number | null;
  quantity: number;
  first_number: number;
  created_by: string | null;
  created_at: string;
}
