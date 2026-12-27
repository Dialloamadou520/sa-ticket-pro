"use client";

import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CategorySales } from "@/lib/data/dashboard";

export function DownloadCategoryAccounting({
  categories,
  totals,
  showRevenue,
  showPhysical,
  showInvitations,
  filename,
}: {
  categories: CategorySales[];
  totals: {
    tickets: number;
    physical: number;
    physicalScanned: number;
    physicalScannedRevenue: number;
    invitations: number;
    total: number;
    totalScanned: number;
    revenue: number;
  };
  showRevenue: boolean;
  showPhysical: boolean;
  showInvitations: boolean;
  filename: string;
}) {
  function download() {
    const header = [
      "Catégorie",
      "Prix unitaire (FCFA)",
      "Vendus en ligne",
      ...(showPhysical ? ["Billets physiques", "Physiques scannés"] : []),
      ...(showInvitations ? ["Invitations"] : []),
      "Total tickets",
      "Entrées scannées",
      ...(showRevenue ? ["Recettes en ligne (FCFA)"] : []),
      ...(showRevenue && showPhysical ? ["Montant physiques scannés (FCFA)"] : []),
    ];

    const dataRows = categories.map((c) => [
      c.name,
      c.unitPrice !== null ? c.unitPrice : "",
      c.tickets,
      ...(showPhysical ? [c.physical, c.physicalScanned] : []),
      ...(showInvitations ? [c.invitations] : []),
      c.total,
      c.totalScanned,
      ...(showRevenue ? [c.revenue] : []),
      ...(showRevenue && showPhysical ? [c.physicalScannedRevenue] : []),
    ]);

    const totalRow = [
      "TOTAL",
      "",
      totals.tickets,
      ...(showPhysical ? [totals.physical, totals.physicalScanned] : []),
      ...(showInvitations ? [totals.invitations] : []),
      totals.total,
      totals.totalScanned,
      ...(showRevenue ? [totals.revenue] : []),
      ...(showRevenue && showPhysical ? [totals.physicalScannedRevenue] : []),
    ];

    const csv = [
      header,
      ...dataRows,
      totalRow,
    ]
      .map((row) =>
        row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")
      )
      .join("\n");

    const blob = new Blob(["\uFEFF" + csv], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={download}
      disabled={categories.length === 0}
    >
      <Download className="h-4 w-4" />
      Exporter CSV
    </Button>
  );
}
