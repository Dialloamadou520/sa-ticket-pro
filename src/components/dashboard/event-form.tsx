"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { toast } from "sonner";
import { ImagePlus, Loader2, Plus, Trash2 } from "lucide-react";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import type { EventFormState } from "@/app/dashboard/actions";
import { DEFAULT_EVENT_DURATION_HOURS } from "@/lib/format";
import type { Category, Event } from "@/lib/types";

interface TierRow {
  id?: string;
  name: string;
  price: string;
  capacity: string;
}

interface Props {
  action: (prev: EventFormState, formData: FormData) => Promise<EventFormState>;
  categories: Category[];
  event?: Event;
  submitLabel: string;
}

export function EventForm({ action, categories, event, submitLabel }: Props) {
  const [state, formAction, pending] = useActionState(action, {});
  const router = useRouter();
  const [bannerUrl, setBannerUrl] = useState(event?.banner_url ?? "");
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const data = new FormData();
      data.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: data });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Échec de l'upload de l'image.");
        return;
      }
      setBannerUrl(json.url);
      toast.success("Image importée.");
    } catch {
      toast.error("Connexion impossible. Réessayez.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }
  const [tiers, setTiers] = useState<TierRow[]>(
    event?.tiers && event.tiers.length > 0
      ? [...event.tiers]
          .sort((a, b) => a.position - b.position)
          .map((t) => ({
            id: t.id,
            name: t.name,
            price: String(t.price),
            capacity: t.capacity != null ? String(t.capacity) : "",
          }))
      : [
          {
            name: "",
            price: event ? String(event.price) : "",
            capacity: event?.capacity ? String(event.capacity) : "",
          },
        ]
  );

  function updateTier(i: number, field: keyof TierRow, value: string) {
    setTiers((rows) =>
      rows.map((r, idx) => (idx === i ? { ...r, [field]: value } : r))
    );
  }
  function addTier() {
    setTiers((rows) => [...rows, { name: "", price: "", capacity: "" }]);
  }
  function removeTier(i: number) {
    setTiers((rows) => (rows.length > 1 ? rows.filter((_, idx) => idx !== i) : rows));
  }

  const tiersJson = JSON.stringify(
    tiers
      .filter((t) => t.name.trim())
      .map((t) => ({
        ...(t.id ? { id: t.id } : {}),
        name: t.name.trim(),
        price: t.price.trim() === "" ? "" : Number(t.price),
        capacity: t.capacity.trim() === "" ? "" : Number(t.capacity),
      }))
  );
  const totalTickets = tiers.reduce(
    (s, t) => s + (Number(t.capacity) > 0 ? Math.floor(Number(t.capacity)) : 0),
    0
  );
  const validPrices = tiers
    .map((t) => (t.price.trim() === "" ? NaN : Number(t.price)))
    .filter((p) => Number.isFinite(p) && p >= 0);
  const minPrice = validPrices.length > 0 ? Math.min(...validPrices) : null;

  useEffect(() => {
    if (state.success) {
      toast.success("Événement enregistré !");
      router.push("/dashboard/evenements");
      router.refresh();
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, router]);

  const startDate = event ? new Date(event.starts_at) : null;
  const dateValue = startDate ? startDate.toISOString().slice(0, 10) : "";
  const timeValue = startDate ? startDate.toISOString().slice(11, 16) : "20:00";
  const endTimeValue = event?.ends_at
    ? new Date(event.ends_at).toISOString().slice(11, 16)
    : "";

  return (
    <form action={formAction} className="space-y-6">
      <div>
        <Label htmlFor="title">Titre de l&apos;événement *</Label>
        <Input id="title" name="title" required defaultValue={event?.title} placeholder="Ex: Dakar Music Night" />
      </div>

      <div>
        <Label htmlFor="description">Description</Label>
        <Textarea
          id="description"
          name="description"
          defaultValue={event?.description ?? ""}
          placeholder="Décrivez votre événement..."
        />
      </div>

      <div>
        <Label>Image de l&apos;événement</Label>
        <input type="hidden" name="banner_url" value={bannerUrl} />
        {bannerUrl && (
          <div className="relative mb-3 h-40 w-full overflow-hidden rounded-xl border border-slate-200">
            <Image
              src={bannerUrl}
              alt="Aperçu de la bannière"
              fill
              className="object-cover"
              unoptimized
            />
            <button
              type="button"
              onClick={() => setBannerUrl("")}
              className="absolute right-2 top-2 rounded-lg bg-white/90 p-1.5 text-slate-600 shadow hover:text-red-600"
              aria-label="Retirer l'image"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={onPickImage}
            className="hidden"
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="w-full justify-center sm:w-auto"
          >
            {uploading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Import en cours…
              </>
            ) : (
              <>
                <ImagePlus className="h-4 w-4" /> Importer une image
              </>
            )}
          </Button>
          <span className="text-xs text-slate-400">JPG/PNG, 5 Mo max</span>
        </div>
        <Input
          className="mt-3"
          type="url"
          value={bannerUrl}
          onChange={(e) => setBannerUrl(e.target.value)}
          placeholder="…ou collez une URL d'image (https://)"
        />
      </div>

      <div>
        <Label htmlFor="category_id">Catégorie d&apos;événement</Label>
        <Select id="category_id" name="category_id" defaultValue={event?.category_id ?? ""}>
          <option value="">— Choisir —</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <Label htmlFor="date">Date *</Label>
          <Input id="date" name="date" type="date" required defaultValue={dateValue} />
        </div>
        <div>
          <Label htmlFor="time">Heure de début</Label>
          <Input id="time" name="time" type="time" defaultValue={timeValue} />
        </div>
        <div>
          <Label htmlFor="end_time">Heure de fin</Label>
          <Input id="end_time" name="end_time" type="time" defaultValue={endTimeValue} />
          <p className="mt-1 text-xs text-slate-500">
            La vente de tickets reste ouverte jusqu&apos;à cette heure. Sans
            heure de fin : {DEFAULT_EVENT_DURATION_HOURS} h après le début.
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="location">Lieu *</Label>
          <Input id="location" name="location" required defaultValue={event?.location} placeholder="Grand Théâtre" />
        </div>
        <div>
          <Label htmlFor="city">Ville</Label>
          <Input id="city" name="city" defaultValue={event?.city ?? ""} placeholder="Dakar" />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
        <div className="flex items-center justify-between">
          <div>
            <Label className="mb-0">Catégories de tickets *</Label>
            <p className="text-xs text-slate-400">
              Précisez toujours chaque catégorie de billet (ex. Prévente,
              Classique, VIP, Tribune) avec son prix et son nombre de places.
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          <div className="hidden gap-2 text-xs font-medium text-slate-500 sm:grid sm:grid-cols-[1fr_130px_130px_40px]">
            <span>Nom de la catégorie *</span>
            <span>Prix (FCFA) *</span>
            <span>Nombre de tickets *</span>
            <span />
          </div>
          {tiers.map((t, i) => (
            <div
              key={i}
              className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-[1fr_130px_130px_40px] sm:border-0 sm:bg-transparent sm:p-0"
            >
              <div className="col-span-2 sm:col-span-1">
                <label className="mb-1 block text-xs font-medium text-slate-500 sm:hidden">
                  Nom de la catégorie *
                </label>
                <Input
                  value={t.name}
                  required
                  minLength={2}
                  maxLength={40}
                  onChange={(e) => updateTier(i, "name", e.target.value)}
                  placeholder="Ex: Prévente, Classique, VIP"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500 sm:hidden">
                  Prix (FCFA) *
                </label>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  required
                  value={t.price}
                  onChange={(e) => updateTier(i, "price", e.target.value)}
                  placeholder="Ex: 5000"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500 sm:hidden">
                  Nombre de tickets *
                </label>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  required
                  value={t.capacity}
                  onChange={(e) => updateTier(i, "capacity", e.target.value)}
                  placeholder="Ex: 200"
                />
              </div>
              {tiers.length > 1 ? (
                <button
                  type="button"
                  onClick={() => removeTier(i)}
                  className="col-span-2 flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-300 text-sm text-slate-500 hover:bg-red-50 hover:text-red-600 sm:col-span-1 sm:w-10 sm:gap-0"
                  aria-label="Supprimer la catégorie"
                >
                  <Trash2 className="h-4 w-4" />
                  <span className="sm:hidden">Supprimer</span>
                </button>
              ) : (
                <span className="hidden sm:block" />
              )}
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={addTier}
            className="inline-flex items-center gap-2 rounded-xl border border-dashed border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:border-brand-400 hover:text-brand-600"
          >
            <Plus className="h-4 w-4" />
            Ajouter une catégorie
          </button>
          <p className="text-xs font-medium text-slate-600">
            Total :{" "}
            <strong className="text-slate-900">
              {totalTickets.toLocaleString("fr-FR")} ticket
              {totalTickets > 1 ? "s" : ""}
            </strong>
            {minPrice !== null && (
              <>
                {" "}
                · à partir de{" "}
                <strong className="text-brand-700">
                  {minPrice === 0
                    ? "Gratuit"
                    : `${minPrice.toLocaleString("fr-FR")} FCFA`}
                </strong>
              </>
            )}
          </p>
        </div>
        <input type="hidden" name="tiers_json" value={tiersJson} />
      </div>

      <div>
        <Label htmlFor="display_fill_percent">
          Jauge de remplissage affichée (optionnel)
        </Label>
        <Input
          id="display_fill_percent"
          name="display_fill_percent"
          type="number"
          min={0}
          max={100}
          defaultValue={event?.display_fill_percent ?? ""}
          placeholder="Ex : 75"
        />
        <p className="mt-1 text-xs text-slate-500">
          Affiche « X % vendu » sur la page publique pour créer un effet
          d&apos;urgence. Laissez vide pour ne rien afficher. Vos ventes réelles
          ne sont pas modifiées et restent visibles uniquement par vous et
          l&apos;administrateur.
        </p>
      </div>

      <div>
        <Label htmlFor="status">Statut</Label>
        <Select id="status" name="status" defaultValue={event?.status ?? "pending"}>
          <option value="draft">Brouillon</option>
          <option value="pending">Soumettre pour validation</option>
        </Select>
        <p className="mt-1 text-xs text-slate-400">
          Les événements doivent être validés par un administrateur avant
          publication.
        </p>
      </div>

      <Button
        type="submit"
        size="lg"
        disabled={pending}
        className="w-full justify-center sm:w-auto"
      >
        {pending ? "Enregistrement..." : submitLabel}
      </Button>
    </form>
  );
}
