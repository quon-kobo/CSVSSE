// Excel-style 2-pane print screen with live page preview and direct Windows printing / PDF export.

import { invoke } from "@tauri-apps/api/core";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { Doc, Rect } from "./doc";
import { colName, isNumeric, type Grid } from "./grid";
import { L } from "./i18n";
import { IN_TAURI } from "./ipc";
import { alertMsg, ask, enterModal, hideBusy, showBusy, yieldToPaint } from "./ui";

export interface PrintContext {
  doc: Doc;
  grid: Grid;
  title: string;
}

type PrintScope = "all" | "selection";
type PrintOrientation = "portrait" | "landscape";
type PrintScale = "fitWidth" | "actual";
type PaperId = "a4" | "a3" | "b5" | "b4" | "letter";
type MarginPreset = "normal" | "narrow" | "wide" | "custom";
type PageMode = "all" | "custom";
type ColorMode = "color" | "grayscale";
type DuplexMode = "oneSided" | "longEdge" | "shortEdge";

interface PrintOptions {
  printer: string;
  scope: PrintScope;
  paper: PaperId;
  orientation: PrintOrientation;
  margins: MarginPreset;
  marginTbMm: number;
  marginLrMm: number;
  scale: PrintScale;
  copies: number;
  pageMode: PageMode;
  pageRanges: string;
  colorMode: ColorMode;
  duplex: DuplexMode;
  repeatHeader: boolean;
  gridlines: boolean;
  rowColHeaders: boolean;
  docHeader: boolean;
  pageNumbers: boolean;
}

interface PageRange {
  start: number;
  end: number;
}

interface PaginatedPreview {
  pages: PageRange[];
  truncated: boolean;
  totalRows: number;
  previewRows: number;
  overflow: boolean;
  paperW: number;
  paperH: number;
  padTop: number;
  padSide: number;
  padBottom: number;
  repeatCount: number;
  tableStartHtml: string;
}

const PDF_PRINTER = "__CSVSSE_PDF__";
const PREVIEW_MAX_ROWS = 500;
const WARN_ROWS = 5_000;
const WARN_CELLS = 100_000;
const HUGE_ROWS = 50_000;
const HUGE_CELLS = 1_000_000;
const MM_TO_PX = 96 / 25.4;
const FOOTER_H = 22;
const PAGE_STYLE_ID = "print-page-style";
const PAGE_RANGE_RE = /^\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*$/;

const PAPERS: Record<PaperId, { w: number; h: number; label: () => string }> = {
  a4: { w: 210, h: 297, label: () => "A4" },
  a3: { w: 297, h: 420, label: () => "A3" },
  b5: { w: 182, h: 257, label: () => "B5" },
  b4: { w: 257, h: 364, label: () => "B4" },
  letter: { w: 215.9, h: 279.4, label: () => L().printPaperLetter },
};

const MARGIN_PRESETS: Record<Exclude<MarginPreset, "custom">, { tb: number; lr: number }> = {
  normal: { tb: 15, lr: 12 },
  narrow: { tb: 8, lr: 7 },
  wide: { tb: 22, lr: 20 },
};

let savedOpts: Partial<PrintOptions> = {};

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

function resolvePaperMm(opts: PrintOptions) {
  const base = PAPERS[opts.paper];
  const wMm = opts.orientation === "landscape" ? base.h : base.w;
  const hMm = opts.orientation === "landscape" ? base.w : base.h;
  return { shortMm: base.w, longMm: base.h, wMm, hMm };
}

function resolveMarginsMm(opts: PrintOptions) {
  const tb =
    opts.margins === "custom"
      ? clamp(Number.isFinite(opts.marginTbMm) ? opts.marginTbMm : 15, 0, 60)
      : MARGIN_PRESETS[opts.margins].tb;
  const lr =
    opts.margins === "custom"
      ? clamp(Number.isFinite(opts.marginLrMm) ? opts.marginLrMm : 12, 0, 60)
      : MARGIN_PRESETS[opts.margins].lr;
  const top = tb;
  const bottom = opts.pageNumbers ? Math.max(tb, 10) : tb;
  return { top, bottom, side: lr };
}

function resolveRange(ctx: PrintContext, scope: PrintScope): Rect {
  if (scope === "all") {
    return {
      r0: 0,
      c0: 0,
      r1: Math.max(0, ctx.doc.rowCount - 1),
      c1: Math.max(0, ctx.doc.colCount - 1),
    };
  }
  const s = ctx.grid.selRect();
  return {
    r0: Math.min(s.r0, s.r1),
    c0: Math.min(s.c0, s.c1),
    r1: Math.max(s.r0, s.r1),
    c1: Math.max(s.c0, s.c1),
  };
}

function rangeMetrics(r: Rect) {
  const rows = Math.max(0, r.r1 - r.r0 + 1);
  const cols = Math.max(0, r.c1 - r.c0 + 1);
  return { rows, cols, cells: rows * cols };
}

function sumColWidths(ctx: PrintContext, c0: number, c1: number): number {
  let w = 0;
  for (let c = c0; c <= c1; c++) w += Math.max(36, ctx.grid.colWidth(c));
  return w;
}

function formatRef(r: Rect): string {
  const a = `${colName(r.c0)}${r.r0 + 1}`;
  const b = `${colName(r.c1)}${r.r1 + 1}`;
  return a === b ? a : `${a}:${b}`;
}

function buildDocHeaderHtml(title: string, dateStr: string): string {
  return `<div class="print-doc-header"><span class="print-doc-title">${esc(title)}</span><span class="print-doc-date">${esc(dateStr)}</span></div>`;
}

function buildTableStartHtml(
  ctx: PrintContext,
  r: Rect,
  opts: PrintOptions,
  contentW: number,
  rowCount: number,
): { html: string; repeatCount: number; overflow: boolean } {
  const colWidths: number[] = [];
  if (opts.rowColHeaders) colWidths.push(40);
  for (let c = r.c0; c <= r.c1; c++) colWidths.push(Math.max(36, ctx.grid.colWidth(c)));
  const totalW = Math.max(1, colWidths.reduce((a, b) => a + b, 0));

  const overflow = opts.scale === "actual" && totalW > contentW;
  const scale = opts.scale === "fitWidth" ? Math.min(1, Math.max(0.55, contentW / totalW)) : 1;

  const cls = [
    "print-table",
    opts.scale === "fitWidth" ? "fit-width" : "actual-size",
    opts.gridlines ? "with-grid" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const parts: string[] = [];
  parts.push(`<table class="${cls}" style="--print-scale: ${scale.toFixed(3)}"><colgroup>`);
  for (const w of colWidths) {
    if (opts.scale === "fitWidth") {
      parts.push(`<col style="width: ${((w / totalW) * 100).toFixed(3)}%">`);
    } else {
      parts.push(`<col style="width: ${w}px">`);
    }
  }
  parts.push(`</colgroup>`);

  const repeatCount =
    opts.repeatHeader && rowCount > 1
      ? opts.scope === "all"
        ? Math.min(rowCount - 1, Math.max(1, ctx.grid.frozenRows))
        : 1
      : 0;

  if (opts.rowColHeaders || repeatCount > 0) {
    parts.push(`<thead>`);
    if (opts.rowColHeaders) {
      parts.push(`<tr class="print-col-hdr"><th class="print-corner"></th>`);
      for (let c = r.c0; c <= r.c1; c++) parts.push(`<th>${esc(colName(c))}</th>`);
      parts.push(`</tr>`);
    }
    for (let i = 0; i < repeatCount; i++) {
      const rowIdx = r.r0 + i;
      parts.push(`<tr class="print-repeat-row">`);
      if (opts.rowColHeaders) parts.push(`<th class="print-row-hdr">${rowIdx + 1}</th>`);
      for (let c = r.c0; c <= r.c1; c++) {
        const v = ctx.doc.get(rowIdx, c);
        const num = isNumeric(v.trim());
        parts.push(`<th${num ? ' class="num"' : ""}>${esc(v)}</th>`);
      }
      parts.push(`</tr>`);
    }
    parts.push(`</thead>`);
  }

  return { html: parts.join(""), repeatCount, overflow };
}

function buildRowsHtml(
  ctx: PrintContext,
  r: Rect,
  rowStart: number,
  rowEnd: number,
  opts: PrintOptions,
): string {
  const parts: string[] = [];
  for (let rowIdx = rowStart; rowIdx <= rowEnd; rowIdx++) {
    parts.push(`<tr>`);
    if (opts.rowColHeaders) parts.push(`<th class="print-row-hdr">${rowIdx + 1}</th>`);
    for (let c = r.c0; c <= r.c1; c++) {
      const v = ctx.doc.get(rowIdx, c);
      const num = isNumeric(v.trim());
      parts.push(`<td${num ? ' class="num"' : ""}>${esc(v)}</td>`);
    }
    parts.push(`</tr>`);
  }
  return parts.join("");
}

function paginatePreview(ctx: PrintContext, opts: PrintOptions, dateStr: string): PaginatedPreview {
  const r = resolveRange(ctx, opts.scope);
  const totalRows = r.r1 - r.r0 + 1;
  const previewRows = Math.min(totalRows, PREVIEW_MAX_ROWS);
  const truncated = totalRows > PREVIEW_MAX_ROWS;

  const { wMm, hMm } = resolvePaperMm(opts);
  const m = resolveMarginsMm(opts);

  const paperW = Math.round(wMm * MM_TO_PX);
  const paperH = Math.round(hMm * MM_TO_PX);
  const padTop = Math.round(m.top * MM_TO_PX);
  const padSide = Math.round(m.side * MM_TO_PX);
  const padBottom = Math.round(m.bottom * MM_TO_PX);

  const contentW = Math.max(80, paperW - padSide * 2);
  const contentH = Math.max(80, paperH - padTop - padBottom - (opts.pageNumbers ? FOOTER_H : 0));

  const { html: tableStartHtml, repeatCount, overflow } = buildTableStartHtml(
    ctx,
    r,
    opts,
    contentW,
    totalRows,
  );

  const bodyStart = r.r0 + repeatCount;
  const bodyEnd = r.r0 + previewRows - 1;

  if (bodyStart > bodyEnd) {
    return {
      pages: [{ start: bodyStart, end: bodyEnd }],
      truncated,
      totalRows,
      previewRows,
      overflow,
      paperW,
      paperH,
      padTop,
      padSide,
      padBottom,
      repeatCount,
      tableStartHtml,
    };
  }

  const measure = document.createElement("div");
  measure.className = "print-measure";
  measure.style.width = `${contentW}px`;
  measure.innerHTML =
    (opts.docHeader ? buildDocHeaderHtml(ctx.title, dateStr) : "") +
    tableStartHtml +
    "<tbody>" +
    buildRowsHtml(ctx, r, bodyStart, bodyEnd, opts) +
    "</tbody></table>";
  document.body.append(measure);

  let docHdrH = 0;
  let theadH = 0;
  let rowHs: number[] = [];
  try {
    const hdrEl = measure.querySelector<HTMLElement>(".print-doc-header");
    if (hdrEl) docHdrH = hdrEl.getBoundingClientRect().height + 8;
    const theadEl = measure.querySelector<HTMLElement>("thead");
    if (theadEl) theadH = theadEl.getBoundingClientRect().height;
    rowHs = Array.from(measure.querySelectorAll<HTMLElement>("tbody > tr")).map(
      (tr) => tr.getBoundingClientRect().height,
    );
  } finally {
    measure.remove();
  }

  const pages: PageRange[] = [];
  const firstLimit = Math.max(40, contentH - docHdrH - theadH);
  const nextLimit = Math.max(40, contentH - theadH);

  let idx = 0;
  while (idx < rowHs.length) {
    const limit = pages.length === 0 ? firstLimit : nextLimit;
    const startIdx = idx;
    let used = 0;
    while (idx < rowHs.length) {
      const h = rowHs[idx];
      if (idx > startIdx && used + h > limit) break;
      used += h;
      idx++;
    }
    pages.push({
      start: bodyStart + startIdx,
      end: bodyStart + idx - 1,
    });
  }

  return {
    pages,
    truncated,
    totalRows,
    previewRows,
    overflow,
    paperW,
    paperH,
    padTop,
    padSide,
    padBottom,
    repeatCount,
    tableStartHtml,
  };
}

function setPageStyle(opts: PrintOptions): void {
  document.getElementById(PAGE_STYLE_ID)?.remove();
  const { wMm, hMm } = resolvePaperMm(opts);
  const m = resolveMarginsMm(opts);
  const st = document.createElement("style");
  st.id = PAGE_STYLE_ID;
  st.textContent = `@page {
  size: ${wMm}mm ${hMm}mm;
  margin: ${m.top}mm ${m.side}mm ${m.bottom}mm ${m.side}mm;
  ${
    opts.pageNumbers
      ? `@bottom-center { content: counter(page) " / " counter(pages); font-size: 8.5pt; color: #555; font-family: "Segoe UI", "Yu Gothic UI", "Meiryo UI", sans-serif; }`
      : ""
  }
}`;
  document.head.append(st);
}

function buildFullPrintHtml(ctx: PrintContext, opts: PrintOptions, dateStr: string): string {
  const r = resolveRange(ctx, opts.scope);
  const rowCount = r.r1 - r.r0 + 1;
  const { wMm } = resolvePaperMm(opts);
  const m = resolveMarginsMm(opts);
  const contentW = Math.max(80, Math.round((wMm - m.side * 2) * MM_TO_PX));
  const { html: tableStartHtml, repeatCount } = buildTableStartHtml(ctx, r, opts, contentW, rowCount);

  const parts: string[] = [];
  if (opts.docHeader) parts.push(buildDocHeaderHtml(ctx.title, dateStr));
  parts.push(tableStartHtml);
  parts.push("<tbody>");
  if (r.r0 + repeatCount <= r.r1) {
    parts.push(buildRowsHtml(ctx, r, r.r0 + repeatCount, r.r1, opts));
  }
  parts.push("</tbody></table>");
  return parts.join("");
}

function toRustPrintOpts(opts: PrintOptions) {
  const { shortMm, longMm } = resolvePaperMm(opts);
  const m = resolveMarginsMm(opts);
  return {
    printer: opts.printer === PDF_PRINTER ? "" : opts.printer,
    orientation: opts.orientation,
    paperWidthMm: shortMm,
    paperHeightMm: longMm,
    marginTopMm: m.top,
    marginBottomMm: m.bottom,
    marginLeftMm: m.side,
    marginRightMm: m.side,
    copies: clamp(Math.round(opts.copies || 1), 1, 999),
    colorMode: opts.colorMode,
    duplex: opts.duplex,
    pageRanges: opts.pageMode === "custom" ? opts.pageRanges.trim() : "",
  };
}

function defaultPdfName(title: string): string {
  const base = title.replace(/\.[^.]+$/, "");
  return `${base || "document"}.pdf`;
}

async function runBrowserPrint(ctx: PrintContext, opts: PrintOptions, dateStr: string): Promise<void> {
  const root = document.getElementById("print-root");
  if (!root) return;

  showBusy(L().printPreparing);
  await yieldToPaint();

  let cleaned = false;
  let fallbackTimer = 0;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(fallbackTimer);
    window.removeEventListener("afterprint", cleanup);
    root.innerHTML = "";
    root.classList.remove("grayscale");
    document.getElementById(PAGE_STYLE_ID)?.remove();
  };

  try {
    setPageStyle(opts);
    root.classList.toggle("grayscale", opts.colorMode === "grayscale");
    root.innerHTML = buildFullPrintHtml(ctx, opts, dateStr);
    hideBusy();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
    fallbackTimer = window.setTimeout(cleanup, 200);
  } catch (e) {
    hideBusy();
    cleanup();
    await alertMsg(String(e));
  }
}

async function runDirectOrPdfPrint(
  ctx: PrintContext,
  opts: PrintOptions,
  dateStr: string,
): Promise<string | null> {
  const t = L();
  const isPdf = opts.printer === PDF_PRINTER;

  let pdfPath: string | null = null;
  if (isPdf) {
    const p = await saveDialog({
      defaultPath: defaultPdfName(ctx.title),
      filters: [{ name: t.printPdfFilter, extensions: ["pdf"] }],
    });
    if (!p) return null;
    pdfPath = p;
  }

  const root = document.getElementById("print-root");
  if (!root) return null;

  showBusy(isPdf ? t.printSavingPdf : t.printSending);
  await yieldToPaint();

  try {
    setPageStyle(opts);
    root.classList.toggle("grayscale", opts.colorMode === "grayscale");
    root.innerHTML = buildFullPrintHtml(ctx, opts, dateStr);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );

    const rustOpts = toRustPrintOpts(opts);
    if (isPdf && pdfPath) {
      await invoke("print_to_pdf", { path: pdfPath, opts: rustOpts });
      const fileName = pdfPath.split(/[\\/]/).pop() ?? pdfPath;
      return t.printPdfSaved(fileName);
    }
    await invoke("print_direct", { opts: rustOpts });
    return t.printSent(opts.printer);
  } catch (e) {
    hideBusy();
    await alertMsg(String(e));
    return null;
  } finally {
    hideBusy();
    root.innerHTML = "";
    root.classList.remove("grayscale");
    document.getElementById(PAGE_STYLE_ID)?.remove();
  }
}

export async function openPrintDialog(ctx: PrintContext): Promise<void> {
  ctx.grid.commitEdit();
  const t = L();
  if (ctx.doc.rowCount === 0 || ctx.doc.colCount === 0) {
    await alertMsg(t.printEmpty);
    return;
  }

  let printerList: string[] = [];
  let defaultPrinter: string | null = null;
  if (IN_TAURI) {
    try {
      const res = await invoke<{ printers: string[]; default: string | null }>("list_printers");
      if (Array.isArray(res.printers)) printerList = res.printers;
      defaultPrinter = res.default ?? null;
    } catch {
      /* fallback to PDF-only or system dialog */
    }
  }

  const initialPrinter =
    savedOpts.printer &&
    (savedOpts.printer === PDF_PRINTER || printerList.includes(savedOpts.printer))
      ? savedOpts.printer
      : (defaultPrinter && printerList.includes(defaultPrinter)
          ? defaultPrinter
          : printerList[0]) ?? PDF_PRINTER;

  const leaveModal = enterModal();
  const printedAt = new Date().toLocaleString();

  const allRange = resolveRange(ctx, "all");
  const selRange = resolveRange(ctx, "selection");
  const allM = rangeMetrics(allRange);
  const selM = rangeMetrics(selRange);
  const hasDistinctSelection =
    selM.cells > 1 &&
    (selRange.r0 !== allRange.r0 ||
      selRange.c0 !== allRange.c0 ||
      selRange.r1 !== allRange.r1 ||
      selRange.c1 !== allRange.c1);

  const defaultPaper: PaperId = savedOpts.paper ?? "a4";
  const defaultMargins: MarginPreset = savedOpts.margins ?? "normal";
  const defaultOrientation: PrintOrientation =
    savedOpts.orientation ??
    (sumColWidths(ctx, allRange.c0, allRange.c1) >
    Math.round((PAPERS[defaultPaper].w - MARGIN_PRESETS.normal.lr * 2) * MM_TO_PX)
      ? "landscape"
      : "portrait");

  const opts: PrintOptions = {
    printer: initialPrinter,
    scope: "all",
    paper: defaultPaper,
    orientation: defaultOrientation,
    margins: defaultMargins,
    marginTbMm: savedOpts.marginTbMm ?? 15,
    marginLrMm: savedOpts.marginLrMm ?? 12,
    scale: savedOpts.scale ?? "fitWidth",
    copies: savedOpts.copies ?? 1,
    pageMode: savedOpts.pageMode ?? "all",
    pageRanges: savedOpts.pageRanges ?? "",
    colorMode: savedOpts.colorMode ?? "color",
    duplex: savedOpts.duplex ?? "oneSided",
    repeatHeader: savedOpts.repeatHeader ?? true,
    gridlines: savedOpts.gridlines ?? true,
    rowColHeaders: savedOpts.rowColHeaders ?? false,
    docHeader: savedOpts.docHeader ?? true,
    pageNumbers: savedOpts.pageNumbers ?? true,
  };

  // Build 2-pane print screen
  const screen = el("div", "print-screen");
  screen.setAttribute("role", "dialog");
  screen.setAttribute("aria-modal", "true");
  screen.setAttribute("aria-label", t.printTitle);

  const side = el("aside", "print-side");
  const head = el("div", "print-side-head");
  const backBtn = el("button", "btn small", `← ${t.printBack}`);
  backBtn.type = "button";
  const sideTitle = el("div", "print-side-title", t.printTitle);
  head.append(backBtn, sideTitle);

  const runBtn = el("button", "btn primary print-run-btn");
  runBtn.type = "button";
  const runBtnLabel = el("span", "", "");
  runBtn.innerHTML = `<svg viewBox="0 0 16 16"><path d="M4.5 6V2h7v4"/><path d="M3.5 11.5H2.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v3.5a1 1 0 0 1-1 1h-1"/><path d="M4.5 9.5h7v4.5h-7z"/></svg>`;
  runBtn.append(runBtnLabel);

  const statusBox = el("div", "print-status");
  statusBox.setAttribute("role", "status");

  const addOpt = (sel: HTMLSelectElement, value: string, text: string, selected: boolean) => {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = text;
    o.selected = selected;
    sel.append(o);
  };

  // Section 1: Printer, Copies, Pages
  const printerSec = el("section", "set-section");
  const printerField = el("div", "print-field");
  const printerLbl = el("label", "set-heading", t.printPrinter);
  const printerSel = el("select", "set-select");
  printerSel.id = "print-printer";
  printerLbl.htmlFor = printerSel.id;
  for (const name of printerList) {
    addOpt(printerSel, name, name, opts.printer === name);
  }
  if (!printerList.length && IN_TAURI) {
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = t.printNoPrinters;
    emptyOpt.disabled = true;
    printerSel.append(emptyOpt);
  }
  addOpt(printerSel, PDF_PRINTER, t.printToPdfOption, opts.printer === PDF_PRINTER);
  printerField.append(printerLbl, printerSel);

  const copiesPagesRow = el("div", "print-row print-field");
  const copiesWrap = el("div", "");
  const copiesLbl = el("label", "set-heading", t.printCopies);
  const copiesInput = document.createElement("input");
  copiesInput.type = "number";
  copiesInput.className = "print-input";
  copiesInput.id = "print-copies";
  copiesInput.min = "1";
  copiesInput.max = "999";
  copiesInput.value = String(opts.copies);
  copiesLbl.htmlFor = copiesInput.id;
  copiesWrap.append(copiesLbl, copiesInput);

  const pagesWrap = el("div", "");
  const pagesLbl = el("label", "set-heading", t.printPages);
  const pagesSel = el("select", "set-select");
  pagesSel.id = "print-pages-mode";
  pagesLbl.htmlFor = pagesSel.id;
  addOpt(pagesSel, "all", t.printPagesAll, opts.pageMode === "all");
  addOpt(pagesSel, "custom", t.printPagesCustom, opts.pageMode === "custom");
  pagesWrap.append(pagesLbl, pagesSel);
  copiesPagesRow.append(copiesWrap, pagesWrap);

  const pagesCustomRow = el("div", "print-subrow");
  pagesCustomRow.hidden = opts.pageMode !== "custom";
  const pageRangesInput = document.createElement("input");
  pageRangesInput.type = "text";
  pageRangesInput.className = "print-input";
  pageRangesInput.placeholder = t.printPagesPlaceholder;
  pageRangesInput.value = opts.pageRanges;
  pageRangesInput.setAttribute("aria-label", t.printPagesCustom);
  pagesCustomRow.append(pageRangesInput);

  printerSec.append(printerField, copiesPagesRow, pagesCustomRow);

  // Section 2: Print range & Page setup
  const pageSec = el("section", "set-section");
  const scopeField = el("div", "print-field");
  const scopeLbl = el("label", "set-heading", t.printScope);
  const scopeSel = el("select", "set-select");
  scopeSel.id = "print-scope";
  scopeLbl.htmlFor = scopeSel.id;
  addOpt(scopeSel, "all", t.printAll(allM.rows.toLocaleString(), allM.cols.toLocaleString()), true);
  if (hasDistinctSelection || selM.cells >= 1) {
    addOpt(
      scopeSel,
      "selection",
      t.printSelection(formatRef(selRange), selM.rows.toLocaleString(), selM.cols.toLocaleString()),
      false,
    );
  }
  scopeField.append(scopeLbl, scopeSel);

  const paperOriRow = el("div", "print-row print-field");
  const paperSizeWrap = el("div", "");
  const paperLbl = el("label", "set-heading", t.printPaperSize);
  const paperSel = el("select", "set-select");
  paperSel.id = "print-paper";
  paperLbl.htmlFor = paperSel.id;
  for (const id of Object.keys(PAPERS) as PaperId[]) {
    addOpt(paperSel, id, PAPERS[id].label(), opts.paper === id);
  }
  paperSizeWrap.append(paperLbl, paperSel);

  const oriWrap = el("div", "");
  const oriLbl = el("label", "set-heading", t.printOrientation);
  const oriSel = el("select", "set-select");
  oriSel.id = "print-orientation";
  oriLbl.htmlFor = oriSel.id;
  addOpt(oriSel, "portrait", t.printPortrait, opts.orientation === "portrait");
  addOpt(oriSel, "landscape", t.printLandscape, opts.orientation === "landscape");
  oriWrap.append(oriLbl, oriSel);
  paperOriRow.append(paperSizeWrap, oriWrap);

  const marginField = el("div", "print-field");
  const marginLbl = el("label", "set-heading", t.printMargins);
  const marginSel = el("select", "set-select");
  marginSel.id = "print-margins";
  marginLbl.htmlFor = marginSel.id;
  addOpt(marginSel, "normal", t.printMarginNormal, opts.margins === "normal");
  addOpt(marginSel, "narrow", t.printMarginNarrow, opts.margins === "narrow");
  addOpt(marginSel, "wide", t.printMarginWide, opts.margins === "wide");
  addOpt(marginSel, "custom", t.printMarginCustom, opts.margins === "custom");
  marginField.append(marginLbl, marginSel);

  const marginCustomRow = el("div", "print-row print-subrow");
  marginCustomRow.hidden = opts.margins !== "custom";
  const tbWrap = el("div", "");
  const tbLbl = el("label", "set-heading", t.printMarginTopBottom);
  const tbInput = document.createElement("input");
  tbInput.type = "number";
  tbInput.className = "print-input";
  tbInput.id = "print-margin-tb";
  tbInput.min = "0";
  tbInput.max = "60";
  tbInput.step = "1";
  tbInput.value = String(opts.marginTbMm);
  tbLbl.htmlFor = tbInput.id;
  tbWrap.append(tbLbl, tbInput);

  const lrWrap = el("div", "");
  const lrLbl = el("label", "set-heading", t.printMarginLeftRight);
  const lrInput = document.createElement("input");
  lrInput.type = "number";
  lrInput.className = "print-input";
  lrInput.id = "print-margin-lr";
  lrInput.min = "0";
  lrInput.max = "60";
  lrInput.step = "1";
  lrInput.value = String(opts.marginLrMm);
  lrLbl.htmlFor = lrInput.id;
  lrWrap.append(lrLbl, lrInput);
  marginCustomRow.append(tbWrap, lrWrap);

  const scaleField = el("div", "print-field");
  const scaleLbl = el("label", "set-heading", t.printScale);
  const scaleSel = el("select", "set-select");
  scaleSel.id = "print-scale";
  scaleLbl.htmlFor = scaleSel.id;
  addOpt(scaleSel, "fitWidth", t.printFitWidth, opts.scale === "fitWidth");
  addOpt(scaleSel, "actual", t.printActualSize, opts.scale === "actual");
  scaleField.append(scaleLbl, scaleSel);

  const colorDuplexRow = el("div", "print-row print-field");
  const colorWrap = el("div", "");
  const colorLbl = el("label", "set-heading", t.printColor);
  const colorSel = el("select", "set-select");
  colorSel.id = "print-color";
  colorLbl.htmlFor = colorSel.id;
  addOpt(colorSel, "color", t.printColorColor, opts.colorMode === "color");
  addOpt(colorSel, "grayscale", t.printColorGray, opts.colorMode === "grayscale");
  colorWrap.append(colorLbl, colorSel);

  const duplexWrap = el("div", "");
  const duplexLbl = el("label", "set-heading", t.printDuplex);
  const duplexSel = el("select", "set-select");
  duplexSel.id = "print-duplex";
  duplexLbl.htmlFor = duplexSel.id;
  addOpt(duplexSel, "oneSided", t.printDuplexOne, opts.duplex === "oneSided");
  addOpt(duplexSel, "longEdge", t.printDuplexLong, opts.duplex === "longEdge");
  addOpt(duplexSel, "shortEdge", t.printDuplexShort, opts.duplex === "shortEdge");
  duplexWrap.append(duplexLbl, duplexSel);
  colorDuplexRow.append(colorWrap, duplexWrap);

  pageSec.append(scopeField, paperOriRow, marginField, marginCustomRow, scaleField, colorDuplexRow);

  // Section 3: Table options
  const optSec = el("section", "set-section");
  optSec.append(el("div", "set-heading", t.printOptions));

  const addCheck = (checked: boolean, text: string, onChange: (v: boolean) => void) => {
    const lbl = el("label", "set-check");
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = checked;
    chk.addEventListener("change", () => {
      onChange(chk.checked);
      onOptionChanged();
    });
    const span = el("span", "", text);
    lbl.append(chk, span);
    optSec.append(lbl);
    return span;
  };

  const repeatSpan = addCheck(opts.repeatHeader, t.printRepeatHeader, (v) => (opts.repeatHeader = v));
  addCheck(opts.gridlines, t.printGridlines, (v) => (opts.gridlines = v));
  addCheck(opts.rowColHeaders, t.printRowColHeaders, (v) => (opts.rowColHeaders = v));
  addCheck(opts.docHeader, t.printDocHeader, (v) => (opts.docHeader = v));
  addCheck(opts.pageNumbers, t.printPageNumbers, (v) => (opts.pageNumbers = v));

  const warnBox = el("div", "print-warn");
  warnBox.hidden = true;

  const sysDialogBtn = el("button", "print-sys-link", t.printSystemDialog);
  sysDialogBtn.type = "button";

  side.append(head, runBtn, statusBox, printerSec, pageSec, optSec, warnBox, sysDialogBtn);

  // Right preview pane
  const previewPane = el("main", "print-preview-pane");
  const stage = el("div", "print-stage");
  const paperWrap = el("div", "print-paper-wrap");
  const paper = el("div", "print-paper");
  const paperBody = el("div", "print-paper-body");
  const paperFooter = el("div", "print-paper-footer");
  paper.append(paperBody, paperFooter);
  paperWrap.append(paper);
  stage.append(paperWrap);

  const previewBar = el("div", "print-preview-bar");
  const pager = el("div", "print-pager");
  const prevBtn = el("button", "icon-btn");
  prevBtn.type = "button";
  prevBtn.title = t.printPrevPage;
  prevBtn.setAttribute("aria-label", t.printPrevPage);
  prevBtn.innerHTML = `<svg viewBox="0 0 16 16"><path d="m10 4-4 4 4 4"/></svg>`;

  const pageLabel = el("span", "print-page-label");

  const nextBtn = el("button", "icon-btn");
  nextBtn.type = "button";
  nextBtn.title = t.printNextPage;
  nextBtn.setAttribute("aria-label", t.printNextPage);
  nextBtn.innerHTML = `<svg viewBox="0 0 16 16"><path d="m6 4 4 4-4 4"/></svg>`;

  pager.append(prevBtn, pageLabel, nextBtn);
  const barNote = el("div", "print-bar-note");
  previewBar.append(pager, barNote);

  previewPane.append(stage, previewBar);
  screen.append(side, previewPane);
  document.body.append(screen);

  let layout: PaginatedPreview;
  let pageIndex = 0;
  let printing = false;

  const syncControlStates = () => {
    const isPdf = opts.printer === PDF_PRINTER;
    runBtnLabel.textContent = IN_TAURI ? (isPdf ? t.printPdfBtn : t.printDirectBtn) : t.printRun;
    copiesInput.disabled = isPdf;
    duplexSel.disabled = isPdf;
    pagesCustomRow.hidden = opts.pageMode !== "custom";
    marginCustomRow.hidden = opts.margins !== "custom";
    paper.classList.toggle("grayscale", opts.colorMode === "grayscale");
  };

  const fitPaper = () => {
    if (!layout) return;
    const availW = Math.max(160, stage.clientWidth - 48);
    const scale = Math.max(0.25, Math.min(1, availW / layout.paperW));
    paper.style.transform = `scale(${scale})`;
    paperWrap.style.width = `${Math.round(layout.paperW * scale)}px`;
    paperWrap.style.height = `${Math.round(layout.paperH * scale)}px`;
  };

  const renderPage = () => {
    if (!layout) return;
    if (pageIndex >= layout.pages.length) pageIndex = layout.pages.length - 1;
    if (pageIndex < 0) pageIndex = 0;

    const r = resolveRange(ctx, opts.scope);
    const pg = layout.pages[pageIndex];
    const totalLabel = layout.truncated ? `${layout.pages.length}+` : String(layout.pages.length);

    paper.style.width = `${layout.paperW}px`;
    paper.style.height = `${layout.paperH}px`;
    paper.style.padding = `${layout.padTop}px ${layout.padSide}px ${layout.padBottom}px`;

    const parts: string[] = [];
    if (pageIndex === 0 && opts.docHeader) {
      parts.push(buildDocHeaderHtml(ctx.title, printedAt));
    }
    parts.push(layout.tableStartHtml);
    parts.push("<tbody>");
    if (pg.start <= pg.end) {
      parts.push(buildRowsHtml(ctx, r, pg.start, pg.end, opts));
    }
    parts.push("</tbody></table>");
    paperBody.innerHTML = parts.join("");

    paperFooter.hidden = !opts.pageNumbers;
    paperFooter.textContent = opts.pageNumbers ? `${pageIndex + 1} / ${totalLabel}` : "";

    pageLabel.textContent = t.printPageOf(pageIndex + 1, totalLabel);
    prevBtn.disabled = pageIndex <= 0;
    nextBtn.disabled = pageIndex >= layout.pages.length - 1;

    const notes: string[] = [];
    if (layout.truncated) {
      notes.push(
        t.printPreviewTruncated(
          layout.previewRows.toLocaleString(),
          layout.totalRows.toLocaleString(),
        ),
      );
    }
    if (layout.overflow) {
      notes.push(t.printOverflowHint);
    }
    barNote.textContent = notes.join("  |  ");
    barNote.title = barNote.textContent;

    fitPaper();
  };

  const syncSidebarMeta = () => {
    const sc = scopeSel.value as PrintScope;
    opts.scope = sc;
    if (sc === "all") {
      repeatSpan.textContent =
        ctx.grid.frozenRows > 1 ? t.printRepeatFrozen(ctx.grid.frozenRows) : t.printRepeatHeader;
    } else {
      repeatSpan.textContent = t.printRepeatSelHeader;
    }
    const m = rangeMetrics(resolveRange(ctx, sc));
    if (m.rows > WARN_ROWS || m.cells > WARN_CELLS) {
      warnBox.textContent = t.printLargeWarn(m.rows.toLocaleString(), m.cells.toLocaleString());
      warnBox.hidden = false;
    } else {
      warnBox.hidden = true;
    }
  };

  const rebuildPreview = () => {
    syncControlStates();
    syncSidebarMeta();
    layout = paginatePreview(ctx, opts, printedAt);
    pageIndex = 0;
    renderPage();
  };

  function onOptionChanged() {
    statusBox.textContent = "";
    savedOpts = { ...opts };
    rebuildPreview();
  }

  printerSel.addEventListener("change", () => {
    opts.printer = printerSel.value;
    savedOpts = { ...opts };
    statusBox.textContent = "";
    syncControlStates();
  });
  copiesInput.addEventListener("change", () => {
    const n = clamp(Math.round(Number(copiesInput.value) || 1), 1, 999);
    opts.copies = n;
    copiesInput.value = String(n);
    savedOpts = { ...opts };
  });
  pagesSel.addEventListener("change", () => {
    opts.pageMode = pagesSel.value as PageMode;
    savedOpts = { ...opts };
    syncControlStates();
    if (opts.pageMode === "custom") pageRangesInput.focus();
  });
  pageRangesInput.addEventListener("input", () => {
    opts.pageRanges = pageRangesInput.value;
    savedOpts = { ...opts };
  });

  scopeSel.addEventListener("change", onOptionChanged);
  paperSel.addEventListener("change", () => {
    opts.paper = paperSel.value as PaperId;
    onOptionChanged();
  });
  oriSel.addEventListener("change", () => {
    opts.orientation = oriSel.value as PrintOrientation;
    onOptionChanged();
  });
  marginSel.addEventListener("change", () => {
    opts.margins = marginSel.value as MarginPreset;
    onOptionChanged();
  });
  tbInput.addEventListener("change", () => {
    const v = clamp(Number(tbInput.value) || 0, 0, 60);
    opts.marginTbMm = v;
    tbInput.value = String(v);
    onOptionChanged();
  });
  lrInput.addEventListener("change", () => {
    const v = clamp(Number(lrInput.value) || 0, 0, 60);
    opts.marginLrMm = v;
    lrInput.value = String(v);
    onOptionChanged();
  });
  scaleSel.addEventListener("change", () => {
    opts.scale = scaleSel.value as PrintScale;
    onOptionChanged();
  });
  colorSel.addEventListener("change", () => {
    opts.colorMode = colorSel.value as ColorMode;
    savedOpts = { ...opts };
    syncControlStates();
  });
  duplexSel.addEventListener("change", () => {
    opts.duplex = duplexSel.value as DuplexMode;
    savedOpts = { ...opts };
  });

  prevBtn.addEventListener("click", () => {
    if (pageIndex > 0) {
      pageIndex--;
      renderPage();
      stage.scrollTop = 0;
    }
  });
  nextBtn.addEventListener("click", () => {
    if (pageIndex < layout.pages.length - 1) {
      pageIndex++;
      renderPage();
      stage.scrollTop = 0;
    }
  });

  const ro = new ResizeObserver(() => fitPaper());
  ro.observe(stage);

  const confirmHugeIfNeeded = async (): Promise<boolean> => {
    const m = rangeMetrics(resolveRange(ctx, opts.scope));
    if (m.rows > HUGE_ROWS || m.cells > HUGE_CELLS) {
      const ok = await ask(
        t.printHugeConfirm(m.rows.toLocaleString(), m.cells.toLocaleString()),
        [
          { label: t.printContinue, value: "ok", primary: true },
          { label: t.cancel, value: "cancel" },
        ],
        "cancel",
        t.printTitle,
      );
      return ok === "ok";
    }
    return true;
  };

  const handlePrint = async (useSystemDialog = false) => {
    if (printing) return;
    if (opts.pageMode === "custom" && !useSystemDialog && IN_TAURI) {
      const trimmed = opts.pageRanges.trim();
      if (!trimmed || !PAGE_RANGE_RE.test(trimmed)) {
        await alertMsg(t.printPagesInvalid);
        pageRangesInput.focus();
        return;
      }
    }
    savedOpts = { ...opts };
    if (!(await confirmHugeIfNeeded())) {
      runBtn.focus();
      return;
    }

    printing = true;
    statusBox.textContent = "";
    try {
      if (!IN_TAURI || useSystemDialog) {
        await runBrowserPrint(ctx, opts, printedAt);
      } else {
        const msg = await runDirectOrPdfPrint(ctx, opts, printedAt);
        if (msg) statusBox.textContent = msg;
      }
    } finally {
      printing = false;
      runBtn.focus();
    }
  };

  runBtn.addEventListener("click", () => void handlePrint(false));
  sysDialogBtn.addEventListener("click", () => void handlePrint(true));

  await new Promise<void>((resolve) => {
    const close = () => {
      ro.disconnect();
      document.removeEventListener("keydown", onKey, true);
      screen.remove();
      leaveModal();
      resolve();
    };

    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".modal-overlay")) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === "Escape") {
        if (printing) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (ctrl && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        e.stopPropagation();
        void handlePrint(false);
      } else if (e.key === "PageDown") {
        if (pageIndex < layout.pages.length - 1) {
          e.preventDefault();
          pageIndex++;
          renderPage();
          stage.scrollTop = 0;
        }
      } else if (e.key === "PageUp") {
        if (pageIndex > 0) {
          e.preventDefault();
          pageIndex--;
          renderPage();
          stage.scrollTop = 0;
        }
      }
    };

    backBtn.addEventListener("click", close);
    document.addEventListener("keydown", onKey, true);

    rebuildPreview();
    runBtn.focus();
  });
}
