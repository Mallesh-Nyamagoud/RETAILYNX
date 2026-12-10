import { useState } from "react";
import { Download, Image } from "lucide-react";

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function filterColumns(table, keep) {
  const occupied = [];
          Array.from(table.rows).forEach((row, rowIndex) => {
            let columnIndex = 0;
            Array.from(row.cells).forEach(cell => {
              while ((occupied[columnIndex] || 0) > rowIndex) columnIndex++;
              const span = cell.colSpan;
              let remaining = 0;
              for (let i = 0; i < span; i++) {
                if (keep.has(columnIndex + i)) remaining++;
                occupied[columnIndex + i] = rowIndex + cell.rowSpan;
              }
              columnIndex += span;
              if (!remaining) cell.remove();
              else cell.colSpan = remaining;
            });
          });
}

export default function SummaryDownloads({ targetRef, title, dimension, filters, config, disabled, ranking = false, years = [], comparisonLabel, historyLabel = "Historical performance" }) {
  const [chosenYears, setChosenYears] = useState(null);
  const exportYears = chosenYears === null ? years.map(String) : chosenYears.filter(year => years.map(String).includes(year));
  const yearLabel = year => `FY${year}-${String(Number(year) + 1).slice(-2)}`;
  const yearText = exportYears.map(yearLabel).join(", ");
  const noYears = !ranking && exportYears.length === 0;
  const [scope, setScope] = useState("comparison");
  const selectedScope = ranking ? "rank" : scope;
  const scopeLabel = selectedScope === "comparison" ? (comparisonLabel || `${dimension} comparison`) : selectedScope === "history" ? historyLabel : selectedScope === "rank" ? "Store x Brand Rank" : "Full summary";
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const filterText = Object.entries(filters).filter(([, values]) => values.length).map(([key, values]) => {
    const labels = values.map(value => key === "month" ? config?.months?.find(m => String(m.value) === String(value))?.label || value : key === "fy" ? `FY${value}-${String(Number(value) + 1).slice(-2)}` : value);
    return `${key.replaceAll("_", " ")}: ${labels.join(", ")}`;
  }).join("; ") || "All filters";

  async function download(format) {
    const root = targetRef.current;
    const source = selectedScope === "comparison" || selectedScope === "history" ? root?.querySelector(`[data-export-section="${selectedScope}"]`) : root;
    if (!source || working || disabled || noYears) return;
    setWorking(format);
    setError("");
    let host;
    try {
      await document.fonts.ready;
      // Work from a snapshot so scrolling and sticky cells cannot hide export data.
      host = document.createElement("div");
      host.style.cssText = "position:absolute;left:-100000px;top:0;padding:24px;box-sizing:border-box;background:var(--color-base);color:var(--color-text-primary)";
      let width = Math.max(1400, source.clientWidth, ...Array.from(source.querySelectorAll("table"), table => table.scrollWidth + 100));
      host.style.width = `${width}px`;
      const heading = document.createElement("h1");
      heading.textContent = `${title} | ${scopeLabel}`;
      heading.style.cssText = "font-size:24px;font-weight:700;margin-bottom:8px";
      const context = document.createElement("p");
      const generated = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
      context.textContent = `${filterText}${ranking ? "" : ` | Download FY: ${yearText}`} | Generated ${generated} IST`;
      context.style.cssText = "font-size:12px;margin-bottom:20px";
      const clone = source.cloneNode(true);
      clone.style.overflow = "visible";
      clone.style.maxHeight = "none";
      if (!ranking) {
        const selected = new Set(exportYears);
        const comparison = clone.matches('table[data-export-sheet="Comparison"]') ? clone : clone.querySelector('table[data-export-sheet="Comparison"]');
        if (comparison) {
          const keep = new Set([0]);
          let column = 1;
          Array.from(comparison.tHead.rows[0].cells).slice(1).forEach(cell => {
            if (selected.has(cell.dataset.exportYear)) {
              for (let i = 0; i < cell.colSpan; i++) keep.add(column + i);
              if (cell.dataset.exportBase) cell.textContent = `GROWTH vs ${yearLabel(cell.dataset.exportBase)}${cell.dataset.exportMode === "lfytd" ? " LFYTD" : ""}`;
            }
            column += cell.colSpan;
          });
          filterColumns(comparison, keep);
        }
        clone.querySelectorAll('[data-export-month-table] table').forEach(table => {
          table.dataset.exportSheet = "Monthly performance";
          const leaves = Array.from(table.tHead.rows).at(-1).cells;
          const keep = new Set();
          Array.from(leaves).forEach((cell, index) => {
            if (!cell.dataset.exportYear || selected.has(cell.dataset.exportYear)) keep.add(index);
          });
          filterColumns(table, keep);
        });
        clone.querySelectorAll('tbody tr[data-export-year]').forEach(row => {
          if (!selected.has(row.dataset.exportYear)) row.remove();
        });
        if (exportYears.length !== years.length) {
          clone.querySelectorAll('[data-export-history-overview], [data-export-period-caption]').forEach(node => node.remove());
        }
      }
      const searches = Array.from(source.querySelectorAll("input")).map(input => input.value).filter(Boolean);
      if (searches.length) context.textContent += ` | Row search: ${searches.join(", ")}`;
      clone.querySelectorAll('[role="menu"], [data-export-ignore], input, svg').forEach(node => node.remove());
      clone.querySelectorAll("*").forEach(node => {
        node.style.position = "static";
        node.style.maxHeight = "none";
        if (node.tagName === "TABLE") { node.style.minWidth = "0"; node.style.tableLayout = "auto"; }
        node.style.overflow = "visible";
        node.style.textOverflow = "clip";
        node.scrollTop = 0;
        node.scrollLeft = 0;
      });
      host.append(heading, context, clone);
      document.body.append(host);
      // Measure the selected columns instead of retaining the full report width.
      width = Math.max(1000, ...Array.from(clone.querySelectorAll("table"), table => {
        table.style.width = "max-content";
        return table.scrollWidth + 100;
      }));
      host.style.width = `${width}px`;
      clone.querySelectorAll("table").forEach(table => { table.style.width = "100%"; });
      const filename = `${title}-${dimension}-${selectedScope}-${ranking ? "rank" : exportYears.join("_")}-${new Date().toISOString().slice(0, 10)}`.replace(/[^a-z0-9-]+/gi, "-");
      if (format === "xlsx") {
        const XLSX = await import("xlsx");
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[title], [dimension], ["Section", scopeLabel], ["Download FY", ranking ? "Ranking periods as displayed" : yearText], ["Growth", "Compared with the original prior-year baseline, even when that year is not selected for download."], ["Filters", filterText], ["Generated (IST)", generated], ["Row search", searches.join(", ") || "None"], ["Values and contribution percentages reflect the displayed summary; totals retain their filtered-report scope."]]), "Report details");
        clone.querySelectorAll("table").forEach((table, index) => {
          // Keep formatted currency, contribution percentages and multi-line rank cells intact.
          const sheet = XLSX.utils.table_to_sheet(table, { raw: true });
          sheet["!cols"] = Array.from({ length: XLSX.utils.decode_range(sheet["!ref"] || "A1").e.c + 1 }, (_, col) => ({ wch: col ? 26 : 36 }));
          const name = table.dataset.exportSheet || (selectedScope === "rank" ? "Store brand rank" : `Table ${index + 1}`);
          XLSX.utils.book_append_sheet(workbook, sheet, name);
        });
        XLSX.writeFile(workbook, `${filename}.xlsx`);
      } else {
        const height = host.scrollHeight;
        if (width > 16000 || height > 16000 || width * height > 32000000) throw new Error("This summary is too large for one JPG. Select fewer stores or download Excel.");
        const { default: html2canvas } = await import("html2canvas");
        const canvas = await html2canvas(host, {
          backgroundColor: getComputedStyle(document.documentElement).getPropertyValue("--color-base").trim() || "#ffffff",
          scale: Math.min(2, 16000 / Math.max(width, height), Math.sqrt(32000000 / (width * height))),
          width, height, windowWidth: width, windowHeight: height,
          onclone: (_document, element) => { element.style.left = "0"; },
          logging: false,
        });
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.95));
        if (!blob) throw new Error("The image could not be created. Try fewer stores or download Excel.");
        saveBlob(blob, `${filename}.jpg`);
      }
    } catch (e) {
      setError(e.message || "Download failed. Please try again.");
    } finally {
      host?.remove();
      setWorking("");
    }
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      {!ranking && <label className="flex items-center gap-2 text-sm text-text-secondary">Download section
        <select aria-label="Download section" value={scope} onChange={event => { setScope(event.target.value); setError(""); }} disabled={Boolean(working)} className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary">
          <option value="comparison">{comparisonLabel || `${dimension} comparison`}</option>
          <option value="history">{historyLabel}</option>
          <option value="full">Full summary</option>
        </select>
      </label>}
      {!ranking && <fieldset disabled={Boolean(working)} className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2 text-xs text-text-primary">
        <legend className="px-1 text-text-secondary">Download fiscal years</legend>
        <label className="flex items-center gap-1"><input type="checkbox" aria-label="All download fiscal years" checked={years.length > 0 && exportYears.length === years.length} onChange={event => setChosenYears(event.target.checked ? null : [])}/>All FYs</label>
        {years.map(year => <label key={year} className="flex items-center gap-1"><input type="checkbox" aria-label={`Download ${yearLabel(year)}`} checked={exportYears.includes(String(year))} onChange={event => setChosenYears(event.target.checked ? [...exportYears, String(year)] : exportYears.filter(value => value !== String(year)))}/>{yearLabel(year)}</label>)}
      </fieldset>}
      <button type="button" disabled={disabled || Boolean(working) || noYears} onClick={() => download("jpg")} className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold text-text-primary hover:bg-card-hover disabled:opacity-50"><Image size={16}/>{working === "jpg" ? "Creating JPG..." : "Download JPG"}</button>
      <button type="button" disabled={disabled || Boolean(working) || noYears} onClick={() => download("xlsx")} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"><Download size={16}/>{working === "xlsx" ? "Creating Excel..." : "Download Excel"}</button>
    </div>
    <p className="text-xs text-text-muted">Exports {scopeLabel.toLowerCase()}{!ranking && <> for {yearText || "your selected fiscal years"}</>}, with all matching rows and current sorting. Growth retains its original prior-year baseline.</p>
    {working && <p role="status" className="text-xs text-text-muted">Preparing your summary download...</p>}
    {error && <p role="alert" className="text-sm text-negative">{error}</p>}
  </div>;
}
