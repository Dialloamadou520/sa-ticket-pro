import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ChevronRight,
  Gift,
  Printer,
  ScanLine,
  Ticket,
  Wallet,
} from "lucide-react";
import { SalesChart } from "@/components/dashboard/sales-chart";
import { DownloadCategoryAccounting } from "@/components/dashboard/download-category-accounting";
import {
  getEventSalesStats,
  getManageableEventById,
} from "@/lib/data/dashboard";
import { formatPrice } from "@/lib/format";
import { getTierTheme } from "@/lib/tier-theme";

export const metadata: Metadata = { title: "Statistiques" };

export default async function EventStatsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const manageable = await getManageableEventById(id);
  if (!manageable) notFound();
  const { event, isOwner } = manageable;
  const stats = await getEventSalesStats(event);

  const showPhysical = stats.physical > 0;
  const showInvitations = stats.invitations > 0;
  const csvName = `comptabilite-${event.slug || event.id}.csv`;

  const tiles = [
    {
      label: "Billets vendus",
      value: stats.totalTickets.toLocaleString("fr-FR"),
      sub: `sur ${event.capacity}`,
      icon: Ticket,
      tone: "bg-brand-50 text-brand-700",
    },
    {
      label: "Entrées",
      value: stats.totalAllScanned.toLocaleString("fr-FR"),
      sub: stats.totalAllTickets
        ? `${Math.round((stats.totalAllScanned / stats.totalAllTickets) * 100)} % des ${stats.totalAllTickets} billets`
        : "—",
      icon: ScanLine,
      tone: "bg-sky-50 text-sky-700",
    },
    {
      label: "Invitations",
      value: stats.invitations.toLocaleString("fr-FR"),
      sub: `${stats.invitationsScanned} entrée${stats.invitationsScanned > 1 ? "s" : ""}`,
      icon: Gift,
      tone: "bg-purple-50 text-purple-700",
    },
    ...(showPhysical
      ? [
          {
            label: "Physiques scannés",
            value: stats.physicalScanned.toLocaleString("fr-FR"),
            sub: `sur ${stats.physical.toLocaleString("fr-FR")} imprimé${stats.physical > 1 ? "s" : ""}${
              isOwner ? ` · ${formatPrice(stats.physicalScannedRevenue)}` : ""
            }`,
            icon: Printer,
            tone: "bg-slate-100 text-slate-700",
          },
        ]
      : []),
    ...(isOwner
      ? [
          {
            label: "Revenus billets",
            value: formatPrice(stats.totalRevenue),
            sub: "en ligne · hors frais de service",
            icon: Wallet,
            tone: "bg-amber-50 text-amber-700",
          },
        ]
      : []),
  ];

  const soldCategories = stats.categories.filter((c) => c.tickets > 0);

  return (
    <div className="space-y-6">
      <nav className="flex items-center gap-1 text-sm text-slate-500">
        <Link href="/dashboard/evenements" className="hover:text-brand-600">
          Mes événements
        </Link>
        <ChevronRight className="h-4 w-4" />
        <span className="text-slate-700">Statistiques</span>
      </nav>

      <h1 className="text-xl font-bold break-words text-slate-900 sm:text-2xl">
        {event.title}
      </h1>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <div
            key={t.label}
            className="rounded-2xl border border-slate-200 bg-white p-4"
          >
            <span
              className={`inline-flex h-9 w-9 items-center justify-center rounded-xl ${t.tone}`}
            >
              <t.icon className="h-4 w-4" />
            </span>
            <p className="mt-3 text-xs text-slate-500">{t.label}</p>
            <p className="text-lg font-bold break-words text-slate-900">
              {t.value}
            </p>
            <p className="text-[11px] text-slate-400">{t.sub}</p>
          </div>
        ))}
      </div>

      {/* Tableau comptable par catégorie */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
          <div>
            <h2 className="font-semibold text-slate-900">
              Comptabilité par catégorie
            </h2>
            <p className="text-xs text-slate-500">
              Nombre de tickets et recettes ventilés par catégorie
            </p>
          </div>
          <DownloadCategoryAccounting
            categories={stats.categories}
            totals={{
              tickets: stats.totalTickets,
              physical: stats.physical,
              physicalScanned: stats.physicalScanned,
              physicalScannedRevenue: stats.physicalScannedRevenue,
              invitations: stats.invitations,
              total: stats.totalAllTickets,
              totalScanned: stats.totalAllScanned,
              revenue: stats.totalRevenue,
            }}
            showRevenue={isOwner}
            showPhysical={showPhysical}
            showInvitations={showInvitations}
            filename={csvName}
          />
        </div>

        {stats.categories.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-slate-500">
            Aucun ticket émis pour le moment.
          </p>
        ) : (
          <>
            {/* Vue mobile */}
            <ul className="divide-y divide-slate-100 sm:hidden">
              {stats.categories.map((c) => {
                const theme = getTierTheme(c.name);
                return (
                  <li key={c.name} className="space-y-2 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 font-semibold text-slate-900">
                        <span
                          className={`h-2.5 w-2.5 shrink-0 rounded-full ${theme.dot}`}
                        />
                        <span className="truncate">{c.name}</span>
                      </span>
                      <span className="shrink-0 text-sm font-bold text-slate-900">
                        {c.total.toLocaleString("fr-FR")} ticket
                        {c.total > 1 ? "s" : ""}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                      {c.unitPrice !== null && (
                        <span>PU : {formatPrice(c.unitPrice)}</span>
                      )}
                      <span>En ligne : {c.tickets.toLocaleString("fr-FR")}</span>
                      {showPhysical && (
                        <>
                          <span>
                            Physiques : {c.physical.toLocaleString("fr-FR")}
                          </span>
                          <span className="font-medium text-emerald-700">
                            Phys. scannés :{" "}
                            {c.physicalScanned.toLocaleString("fr-FR")}
                          </span>
                        </>
                      )}
                      {showInvitations && (
                        <span>
                          Invitations : {c.invitations.toLocaleString("fr-FR")}
                        </span>
                      )}
                      <span>
                        Entrées : {c.totalScanned.toLocaleString("fr-FR")}
                      </span>
                    </div>
                    {isOwner && (
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs font-semibold">
                        <span className="text-brand-700">
                          En ligne : {formatPrice(c.revenue)}
                        </span>
                        {showPhysical && (
                          <span className="text-emerald-700">
                            Phys. scannés :{" "}
                            {formatPrice(c.physicalScannedRevenue)}
                          </span>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
              <li className="bg-slate-50 p-4">
                <div className="flex items-center justify-between text-sm font-bold text-slate-900">
                  <span>TOTAL</span>
                  <span>
                    {stats.totalAllTickets.toLocaleString("fr-FR")} ticket
                    {stats.totalAllTickets > 1 ? "s" : ""}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium text-slate-600">
                  <span>
                    En ligne : {stats.totalTickets.toLocaleString("fr-FR")}
                  </span>
                  {showPhysical && (
                    <>
                      <span>
                        Physiques : {stats.physical.toLocaleString("fr-FR")}
                      </span>
                      <span className="text-emerald-700">
                        Phys. scannés :{" "}
                        {stats.physicalScanned.toLocaleString("fr-FR")}
                      </span>
                    </>
                  )}
                  {showInvitations && (
                    <span>
                      Invitations : {stats.invitations.toLocaleString("fr-FR")}
                    </span>
                  )}
                  <span>
                    Entrées : {stats.totalAllScanned.toLocaleString("fr-FR")}
                  </span>
                </div>
                {isOwner && (
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-sm font-bold">
                    <span className="text-brand-700">
                      En ligne : {formatPrice(stats.totalRevenue)}
                    </span>
                    {showPhysical && (
                      <span className="text-emerald-700">
                        Phys. scannés :{" "}
                        {formatPrice(stats.physicalScannedRevenue)}
                      </span>
                    )}
                  </div>
                )}
              </li>
            </ul>

            {/* Vue desktop */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-100 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Catégorie</th>
                    <th className="px-4 py-3 text-right">Prix unitaire</th>
                    <th className="px-4 py-3 text-right">Vendus en ligne</th>
                    {showPhysical && (
                      <>
                        <th className="px-4 py-3 text-right">Physiques</th>
                        <th className="px-4 py-3 text-right">
                          Physiques scannés
                        </th>
                      </>
                    )}
                    {showInvitations && (
                      <th className="px-4 py-3 text-right">Invitations</th>
                    )}
                    <th className="px-4 py-3 text-right">Total tickets</th>
                    <th className="px-4 py-3 text-right">Entrées</th>
                    {isOwner && (
                      <th className="px-4 py-3 text-right">
                        Recettes en ligne
                      </th>
                    )}
                    {isOwner && showPhysical && (
                      <th className="px-5 py-3 text-right">
                        Montant phys. scannés
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stats.categories.map((c) => {
                    const theme = getTierTheme(c.name);
                    return (
                      <tr key={c.name} className="hover:bg-slate-50/60">
                        <td className="px-5 py-3 font-medium text-slate-900">
                          <span className="flex items-center gap-2">
                            <span
                              className={`h-2.5 w-2.5 shrink-0 rounded-full ${theme.dot}`}
                            />
                            {c.name}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-slate-600">
                          {c.unitPrice !== null ? formatPrice(c.unitPrice) : "—"}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900">
                          {c.tickets.toLocaleString("fr-FR")}
                        </td>
                        {showPhysical && (
                          <>
                            <td className="px-4 py-3 text-right text-slate-700">
                              {c.physical.toLocaleString("fr-FR")}
                            </td>
                            <td className="px-4 py-3 text-right font-semibold text-emerald-700">
                              {c.physicalScanned.toLocaleString("fr-FR")}
                            </td>
                          </>
                        )}
                        {showInvitations && (
                          <td className="px-4 py-3 text-right text-slate-700">
                            {c.invitations.toLocaleString("fr-FR")}
                          </td>
                        )}
                        <td className="px-4 py-3 text-right font-bold text-slate-900">
                          {c.total.toLocaleString("fr-FR")}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-600">
                          {c.totalScanned.toLocaleString("fr-FR")}
                        </td>
                        {isOwner && (
                          <td className="px-4 py-3 text-right font-semibold text-brand-700">
                            {formatPrice(c.revenue)}
                          </td>
                        )}
                        {isOwner && showPhysical && (
                          <td className="px-5 py-3 text-right font-semibold text-emerald-700">
                            {formatPrice(c.physicalScannedRevenue)}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold text-slate-900">
                  <tr>
                    <td className="px-5 py-3">TOTAL</td>
                    <td className="px-4 py-3 text-right text-slate-400">—</td>
                    <td className="px-4 py-3 text-right">
                      {stats.totalTickets.toLocaleString("fr-FR")}
                    </td>
                    {showPhysical && (
                      <>
                        <td className="px-4 py-3 text-right">
                          {stats.physical.toLocaleString("fr-FR")}
                        </td>
                        <td className="px-4 py-3 text-right text-emerald-700">
                          {stats.physicalScanned.toLocaleString("fr-FR")}
                        </td>
                      </>
                    )}
                    {showInvitations && (
                      <td className="px-4 py-3 text-right">
                        {stats.invitations.toLocaleString("fr-FR")}
                      </td>
                    )}
                    <td className="px-4 py-3 text-right">
                      {stats.totalAllTickets.toLocaleString("fr-FR")}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {stats.totalAllScanned.toLocaleString("fr-FR")}
                    </td>
                    {isOwner && (
                      <td className="px-4 py-3 text-right text-brand-700">
                        {formatPrice(stats.totalRevenue)}
                      </td>
                    )}
                    {isOwner && showPhysical && (
                      <td className="px-5 py-3 text-right text-emerald-700">
                        {formatPrice(stats.physicalScannedRevenue)}
                      </td>
                    )}
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="mb-4 font-semibold text-slate-900">Ventes par jour</h2>
        {stats.daily.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">
            Aucune vente pour le moment.
          </p>
        ) : (
          <SalesChart daily={stats.daily} showRevenue={isOwner} />
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="mb-4 font-semibold text-slate-900">
          Répartition des ventes en ligne
        </h2>
        {soldCategories.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">
            Aucune vente en ligne pour le moment.
          </p>
        ) : (
          <ul className="space-y-4">
            {soldCategories.map((c) => {
              const pct = Math.round((c.tickets / stats.totalTickets) * 100);
              const theme = getTierTheme(c.name);
              return (
                <li key={c.name}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2 font-medium text-slate-900">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${theme.dot}`}
                      />
                      <span className="truncate">{c.name}</span>
                    </span>
                    <span className="shrink-0 font-semibold text-slate-900">
                      {c.tickets}{" "}
                      <span className="font-normal text-slate-500">
                        · {pct} %
                      </span>
                    </span>
                  </div>
                  <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full ${theme.dot}`}
                      style={{ width: `${Math.max(pct, 2)}%` }}
                    />
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {c.scanned} entrée{c.scanned > 1 ? "s" : ""}
                    {isOwner && <> · {formatPrice(c.revenue)}</>}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        {stats.invitations > 0 && (
          <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
            + {stats.invitations} invitation{stats.invitations > 1 ? "s" : ""}{" "}
            gratuite{stats.invitations > 1 ? "s" : ""}, non comptée
            {stats.invitations > 1 ? "s" : ""} dans les ventes.
          </p>
        )}
      </section>
    </div>
  );
}
