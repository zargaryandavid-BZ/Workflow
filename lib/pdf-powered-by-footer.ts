type PdfDoc = InstanceType<typeof import("pdfkit")>;

export const POWERED_BY_FOOTER_TEXT =
  "Powered by pulseprintautomation.com — print shop automation software.";

/**
 * Centered "Powered by" line at the bottom of every page of a packing slip /
 * box label PDF. The doc must be created with `bufferPages: true`; call this
 * right before `doc.end()`.
 */
export function stampPoweredByFooter(
  doc: PdfDoc,
  opts: {
    fontSize?: number;
    bottomOffset?: number;
    /** Box labels: bold so the line reads on thermal prints. Always black. */
    bold?: boolean;
  } = {}
): void {
  const fontSize = opts.fontSize ?? 8;
  // ~2 blank lines under the footer so printers don't clip it.
  const bottomOffset = opts.bottomOffset ?? 40;
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const { width, height, margins } = doc.page;
    // Drawing inside the bottom margin would make PDFKit add a new page.
    const savedBottom = margins.bottom;
    margins.bottom = 0;
    doc
      .font(opts.bold ? "Helvetica-Bold" : "Helvetica")
      .fontSize(fontSize)
      .fillColor("#111827")
      .text(POWERED_BY_FOOTER_TEXT, 0, height - bottomOffset, {
        width,
        align: "center",
        lineBreak: false,
      });
    margins.bottom = savedBottom;
  }
}


/**
 * Big two-line footer for 4×6 thermal box labels, where one line would be too
 * small to print cleanly: "Powered by pulseprintautomation.com" large and bold,
 * "print shop automation software." under it. Starts `bottomOffset` above the
 * page edge.
 */
export function stampThermalPoweredByFooter(
  doc: PdfDoc,
  opts: { mainSize?: number; subSize?: number; bottomOffset?: number } = {}
): void {
  const mainSize = opts.mainSize ?? 10;
  const subSize = opts.subSize ?? 7.5;
  const bottomOffset = opts.bottomOffset ?? 30;
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const { width, height, margins } = doc.page;
    const savedBottom = margins.bottom;
    margins.bottom = 0;
    const top = height - bottomOffset;
    doc
      .font("Helvetica-Bold")
      .fillColor("#111827")
      .fontSize(mainSize)
      .text("Powered by pulseprintautomation.com", 0, top, {
        width,
        align: "center",
        lineBreak: false,
      })
      .fontSize(subSize)
      .text("print shop automation software.", 0, top + mainSize + 1.5, {
        width,
        align: "center",
        lineBreak: false,
      });
    margins.bottom = savedBottom;
  }
}
