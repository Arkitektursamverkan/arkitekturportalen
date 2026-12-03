import React, { useEffect, useState } from "react";
import {
  GlobalStyles, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Tooltip, Typography,
} from "@mui/material";
import PrintIcon from "@mui/icons-material/Print";
import CropPortraitIcon from "@mui/icons-material/CropPortrait";
import CropLandscapeIcon from "@mui/icons-material/CropLandscape";
import { useTranslation } from "react-i18next";

/**
 * Printing a report.
 *
 * The report pages are independent components with no shared shell, so the
 * print support sits beside them rather than in each of them: AppShell mounts
 * the button, the styles and the dateline for whatever report is open, and a
 * new report prints properly without doing anything.
 *
 * What comes out on paper is the report as it stands on screen — the filters
 * chosen, the groups folded out — without the menu, the top bar and the
 * buttons. Ctrl+P gives the same result as the button, with the sheet's
 * direction chosen in the browser's own dialog instead of here.
 */

/** Hidden on paper. */
export const NO_PRINT = "no-print";
/** Hidden on screen. */
export const PRINT_ONLY = "print-only";

/** The name a printout is saved under: the report's heading and the day. */
export function printTitle(heading: string | null | undefined, day: string, fallback: string): string {
  const name = heading?.replace(/\s+/g, " ").trim();
  return name ? `${name} ${day}` : fallback;
}

const today = () => new Date().toLocaleDateString("sv-SE");

const styles = {
  [`.${PRINT_ONLY}`]: { display: "none" },
  "@media print": {
    "@page": { margin: "12mm" },
    [`.${PRINT_ONLY}`]: { display: "block !important" },
    // The shell, and what floats above the page.
    [`.${NO_PRINT}, .MuiDrawer-root, .MuiAppBar-root, .MuiSnackbar-root, .notistack-SnackbarContainer, .MuiTooltip-popper, .MuiPopover-root`]: {
      display: "none !important",
    },
    "html, body, #root": {
      background: "#fff !important",
      height: "auto !important",
      overflow: "visible !important",
    },
    // Laid out for a wide screen, a report is a size too big for a sheet:
    // scaled down, most tables fit an A4 on its end and the text is still 8–9 pt.
    main: {
      zoom: 0.8,
      display: "block !important",
      margin: "0 !important",
      minHeight: "0 !important",
      background: "#fff !important",
    },
    // The spacer that keeps the page clear of the top bar.
    "main > .MuiToolbar-root": { display: "none !important" },
    // Colours carry meaning in the reports (status, type, share) — keep them.
    "*": { printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" },
    // Things to press say nothing on paper. Toggle buttons stay: they show the choice made.
    "main .MuiButton-root, main .MuiIconButton-root": { display: "none !important" },
    "main .MuiPaper-root": { boxShadow: "none !important" },
    "main .MuiCard-root": { border: "1px solid #ddd" },
    // A table prints whole, over as many pages as it takes, heading repeated.
    ".MuiTableContainer-root": { overflow: "visible !important", maxHeight: "none !important" },
    ".MuiTableCell-stickyHeader": { position: "static !important" },
    // … and within the sheet: a wide table wraps its text rather than running off the edge.
    "main table": { width: "100% !important", minWidth: "0 !important", tableLayout: "auto" },
    "main .MuiTableCell-root": {
      fontSize: "8.5pt",
      padding: "3px 6px",
      whiteSpace: "normal !important",
      overflowWrap: "break-word",
    },
    // A row of filters folds, and a filter nothing was chosen in is left out.
    "main .MuiStack-root": { flexWrap: "wrap", rowGap: "8px" },
    'main .MuiFormControl-root:has(input[value=""]):not(:has(.MuiChip-root))': { display: "none !important" },
    thead: { display: "table-header-group" },
    "tr, .MuiChip-root, .MuiAlert-root": { breakInside: "avoid" },
    "h1, h2, h3, h4, h5, h6": { breakAfter: "avoid" },
    // A chart was measured for the screen; let it shrink to the sheet.
    ".recharts-responsive-container, .recharts-wrapper": { maxWidth: "100% !important" },
    ".recharts-wrapper > svg": { maxWidth: "100%", height: "auto" },
    "a[href]": { color: "inherit !important", textDecoration: "none !important" },
  },
} as const;

/**
 * The print styles for the report open, and the name the printout is saved
 * under — set while printing and put back afterwards, so "Save as PDF"
 * suggests the report's name rather than the portal's.
 */
export const ReportPrintStyles: React.FC = () => {
  useEffect(() => {
    let before: string | null = null;
    const onBefore = () => {
      before = document.title;
      const heading = document.querySelector("main h1, main h2, main h3, main h4, main h5")?.textContent;
      document.title = printTitle(heading, today(), before);
    };
    const onAfter = () => {
      if (before !== null) document.title = before;
      before = null;
    };
    window.addEventListener("beforeprint", onBefore);
    window.addEventListener("afterprint", onAfter);
    return () => {
      window.removeEventListener("beforeprint", onBefore);
      window.removeEventListener("afterprint", onAfter);
      onAfter();
    };
  }, []);
  return <GlobalStyles styles={styles} />;
};

/** The line that dates a printout — on paper only. */
export const ReportPrintDateline: React.FC = () => {
  const { t } = useTranslation();
  return (
    <Typography className={PRINT_ONLY} variant="caption" sx={{ color: "text.secondary", px: 3, pt: 1 }}>
      {t("reports.print.printed", { defaultValue: "Utskriven {{date}}", date: today() })}
    </Typography>
  );
};

export type Orientation = "portrait" | "landscape";

/** The rule that turns the sheet; the browser's dialog follows it. */
export function pageRule(orientation: Orientation): string {
  return `@page { size: A4 ${orientation}; margin: 12mm; }`;
}

const PAGE_STYLE_ID = "report-print-page";

function printAs(orientation: Orientation) {
  document.getElementById(PAGE_STYLE_ID)?.remove();
  const style = document.createElement("style");
  style.id = PAGE_STYLE_ID;
  style.textContent = pageRule(orientation);
  document.head.appendChild(style);
  // Gone again afterwards, so a later Ctrl+P is free to choose.
  window.addEventListener("afterprint", () => style.remove(), { once: true });
  window.print();
}

/** Print the report: on its end for most, on its side for a wide table. */
export const ReportPrintButton: React.FC = () => {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label = t("reports.print.action", { defaultValue: "Skriv ut rapporten" });
  const choose = (orientation: Orientation) => {
    setAnchor(null);
    // Let the menu close first, or it is caught halfway on the printout.
    window.setTimeout(() => printAs(orientation), 250);
  };
  return (
    <>
      <Tooltip title={label}>
        <IconButton size="small" aria-label={label} onClick={(e) => setAnchor(e.currentTarget)}>
          <PrintIcon sx={{ fontSize: 17 }} />
        </IconButton>
      </Tooltip>
      <Menu open={Boolean(anchor)} anchorEl={anchor} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => choose("portrait")}>
          <ListItemIcon><CropPortraitIcon fontSize="small" /></ListItemIcon>
          <ListItemText
            primary={t("reports.print.portrait", { defaultValue: "Stående A4" })}
          />
        </MenuItem>
        <MenuItem onClick={() => choose("landscape")}>
          <ListItemIcon><CropLandscapeIcon fontSize="small" /></ListItemIcon>
          <ListItemText
            primary={t("reports.print.landscape", { defaultValue: "Liggande A4" })}
            secondary={t("reports.print.landscapeHint", { defaultValue: "För breda tabeller" })}
          />
        </MenuItem>
      </Menu>
    </>
  );
};
