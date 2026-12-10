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

export default function SummaryDownloads({ targetRef, title, dimension, filters, config, disabled, ranking = false }) {
  const [scope, setScope] = useState("comparison");
  const selectedScope = ranking ? "rank" : scope;
  const scopeLabel = selectedScope === "comparison" ? `${dimension} comparison` : selectedScope === "history" ? "Historical performance" : selectedScope === "rank" ? "Store x Brand Rank" : "Full summary";
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const filterText = Object.entries(filters).filter(([, values]) => values.length).map(([key, values]) => {
    const labels = values.map(value => key === "month" ? config?.months?.find(m => String(m.value) === String(value))?.label || value : key === "fy" ? `FY${value}-${String(Number(value) + 1).slice(-2)}` : value);
    return `${key.replaceAll("_", " ")}: ${labels.join(", ")}`;
  }).join("; ") || "All filters";

  async function download(format) {
    const root = targetRef.current;
    const source = selectedScope === "comparison" || selectedScope === "history" ? root?.querySelector(`[data-export-section="${selectedScope}"]`) : root;
    if (!source || working || disabled) return;
    setWorking(format);
    setError("");
    let host;
    try {
      await document.fonts.ready;
      // Work from a snapshot so scrolling and sticky cells cannot hide export data.
      host = document.createElement("div");
      host.style.cssText = "position:absolute;left:-100000px;top:0;padding:24px;box-sizing:border-box;background:var(--color-base);color:var(--color-text-primary)";
      const width = Math.max(1400, source.clientWidth, ...Array.from(source.querySelectorAll("table"), table => table.scrollWidth + 100));
      host.style.width = `${width}px`;
      const heading = document.createElement("h1");
      heading.textContent = `${title} | ${scopeLabel}`;
      heading.style.cssText = "font-size:24px;font-weight:700;margin-bottom:8px";
      const context = document.createElement("p");
      const generated = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
      context.textContent = `${filterText} | Generated ${generated} IST`;
      context.style.cssText = "font-size:12px;margin-bottom:20px";
      const clone = source.cloneNode(true);
      clone.style.overflow = "visible";
      clone.style.maxHeight = "none";
      const searches = Array.from(source.querySelectorAll("input")).map(input => input.value).filter(Boolean);
      if (searches.length) context.textContent += ` | Row search: ${searches.join(", ")}`;
      clone.querySelectorAll('[role="menu"], input, svg').forEach(node => node.remove());
      clone.querySelectorAll("*").forEach(node => {
        node.style.position = "static";
        node.style.maxHeight = "none";
        node.style.overflow = "visible";
        node.style.textOverflow = "clip";
        node.scrollTop = 0;
        node.scrollLeft = 0;
      });
      host.append(heading, context, clone);
      document.body.append(host);
      const filename = `${title}-${dimension}-${selectedScope}-${new Date().toISOString().slice(0, 10)}`.replace(/[^a-z0-9-]+/gi, "-");
      if (format === "xlsx") {
        const XLSX = await import("xlsx");
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[title], [dimension], ["Section", scopeLabel], ["Filters", filterText], ["Generated (IST)", generated], ["Row search", searches.join(", ") || "None"], ["Values and contribution percentages reflect the displayed summary; totals retain their filtered-report scope."]]), "Report details");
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
          <option value="comparison">{dimension} comparison</option>
          <option value="history">Historical performance</option>
          <option value="full">Full summary</option>
        </select>
      </label>}
      <button type="button" disabled={disabled || Boolean(working)} onClick={() => download("jpg")} className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold text-text-primary hover:bg-card-hover disabled:opacity-50"><Image size={16}/>{working === "jpg" ? "Creating JPG..." : "Download JPG"}</button>
      <button type="button" disabled={disabled || Boolean(working)} onClick={() => download("xlsx")} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"><Download size={16}/>{working === "xlsx" ? "Creating Excel..." : "Download Excel"}</button>
    </div>
    <p className="text-xs text-text-muted">Exports all rows and columns in {scopeLabel.toLowerCase()}, with the current filters and sorting.</p>
    {working && <p role="status" className="text-xs text-text-muted">Preparing your summary download...</p>}
    {error && <p role="alert" className="text-sm text-negative">{error}</p>}
  </div>;
}
