import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import type { Cv } from '../../../generated/prisma/client';
import type { CvContent } from '../cv.mapper';
import { formatMonth, resultLabel, sectionTitle, sectionsForCv } from './layout';

const FONT_DIR = join(__dirname, 'fonts');
const FONTS = {
  regular: readFileSync(join(FONT_DIR, 'NotoSans-Regular.ttf')),
  bold: readFileSync(join(FONT_DIR, 'NotoSans-Bold.ttf')),
  italic: readFileSync(join(FONT_DIR, 'NotoSans-Italic.ttf')),
  bengali: readFileSync(join(FONT_DIR, 'NotoSansBengali-Regular.ttf')),
};
const PAGE = { top: 48, bottom: 48, left: 52, right: 52 };
const ACCENT = '#0A5C78';
const INK = '#0F1B2D';
const BODY = '#20252B';
const BENGALI_CHAR = /[\u0980-\u09FF\u0964\u0965\u200C\u200D]/u;
const SCRIPT_RUNS =
  /[\u0980-\u09FF\u0964\u0965\u200C\u200D]+|[^\u0980-\u09FF\u0964\u0965\u200C\u200D]+/gu;

type TextStyle = 'regular' | 'bold' | 'italic';
type DrawTextOptions = PDFKit.Mixins.TextOptions & { x?: number; y?: number; fontSize?: number };
type Piece = { text: string; font: string; width: number };
type Unit = { pieces: Piece[]; width: number };
type Line = { units: Unit[]; width: number };

function latinFont(style: TextStyle): string {
  return style === 'bold' ? 'NotoBold' : style === 'italic' ? 'NotoItalic' : 'NotoRegular';
}

function asText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

function measure(
  doc: PDFKit.PDFDocument,
  text: string,
  font: string,
  size: number,
  spacing: number,
): number {
  return doc.font(font).fontSize(size).widthOfString(text, { characterSpacing: spacing });
}

// A unit is one whitespace-separated word, split into Bengali and other script runs.
export function toUnit(
  doc: PDFKit.PDFDocument,
  token: string,
  style: TextStyle,
  size: number,
  spacing: number,
): Unit {
  const pieces = (token.match(SCRIPT_RUNS) ?? [token]).map((text) => {
    const font = BENGALI_CHAR.test(text) ? 'NotoBengali' : latinFont(style);
    return { text, font, width: measure(doc, text, font, size, spacing) };
  });
  return { pieces, width: pieces.reduce((sum, piece) => sum + piece.width, 0) };
}

export function layoutMixed(
  doc: PDFKit.PDFDocument,
  text: string,
  style: TextStyle,
  size: number,
  width: number,
  spacing: number,
): Line[] {
  const space = measure(doc, ' ', 'NotoRegular', size, spacing);
  const lines: Line[] = [];
  for (const paragraph of text.split('\n')) {
    let line: Line = { units: [], width: 0 };
    for (const token of paragraph.split(/\s+/).filter(Boolean)) {
      for (const part of splitLongToken(doc, token, width, style, size, spacing)) {
        const unit = toUnit(doc, part, style, size, spacing);
        const needed = line.units.length ? space + unit.width : unit.width;
        if (line.units.length && line.width + needed > width) {
          lines.push(line);
          line = { units: [], width: 0 };
        }
        line.width += line.units.length ? space + unit.width : unit.width;
        line.units.push(unit);
      }
    }
    lines.push(line);
  }
  return lines;
}

function splitLongToken(
  doc: PDFKit.PDFDocument,
  token: string,
  width: number,
  style: TextStyle,
  size: number,
  spacing: number,
): string[] {
  if (BENGALI_CHAR.test(token) || measure(doc, token, latinFont(style), size, spacing) <= width) {
    return [token];
  }
  const parts: string[] = [];
  let current = '';
  for (const char of token) {
    if (current && measure(doc, current + char, latinFont(style), size, spacing) > width) {
      parts.push(current);
      current = '';
    }
    current += char;
  }
  if (current) parts.push(current);
  return parts;
}

function drawText(
  doc: PDFKit.PDFDocument,
  value: unknown,
  style: TextStyle = 'regular',
  options: DrawTextOptions = {},
): void {
  const text = asText(value);
  if (!text) return;
  const {
    x = PAGE.left,
    y = doc.y,
    fontSize = 10,
    lineGap = 0,
    characterSpacing = 0,
    align,
    width,
  } = options;
  const boxWidth = width ?? doc.page.width - PAGE.right - x;
  if (!BENGALI_CHAR.test(text)) {
    doc
      .font(latinFont(style))
      .fontSize(fontSize)
      .text(text, x, y, { width: boxWidth, lineGap, characterSpacing, align });
    doc.x = PAGE.left;
    return;
  }
  const lines = layoutMixed(doc, text, style, fontSize, boxWidth, characterSpacing);
  const lineHeight = doc.font('NotoRegular').fontSize(fontSize).currentLineHeight(true) + lineGap;
  const gap = measure(doc, ' ', 'NotoRegular', fontSize, characterSpacing);
  doc.y = y;
  for (const line of lines) {
    ensureSpace(doc, lineHeight);
    const top = doc.y;
    let cursor = align === 'right' ? x + boxWidth - line.width : x;
    line.units.forEach((unit, unitIndex) => {
      const lastUnit = unitIndex === line.units.length - 1;
      unit.pieces.forEach((piece, pieceIndex) => {
        const lastPiece = pieceIndex === unit.pieces.length - 1;
        const out = lastPiece && !lastUnit ? `${piece.text} ` : piece.text;
        doc.font(piece.font).fontSize(fontSize).text(out, cursor, top, {
          lineBreak: false,
          characterSpacing,
        });
        cursor += piece.width;
      });
      cursor += gap;
    });
    doc.y = top + lineHeight;
  }
  doc.x = PAGE.left;
}

function newPage(doc: PDFKit.PDFDocument): void {
  doc.addPage({ size: 'A4', margins: PAGE });
}

function ensureSpace(doc: PDFKit.PDFDocument, height: number): void {
  if (doc.y + height > doc.page.height - PAGE.bottom) newPage(doc);
}

function blockHeight(doc: PDFKit.PDFDocument, text: string, size: number, width: number): number {
  doc.font('NotoRegular').fontSize(size);
  if (BENGALI_CHAR.test(text)) {
    return (
      layoutMixed(doc, text, 'regular', size, width, 0).length * (doc.currentLineHeight(true) + 1)
    );
  }
  return doc.heightOfString(text, { width, lineGap: 1 });
}

function pageWidth(doc: PDFKit.PDFDocument): number {
  return doc.page.width - PAGE.left - PAGE.right;
}

function contactLine(content: CvContent): string {
  return [
    content.contactEmail,
    content.phone,
    content.location,
    content.linkedinUrl,
    content.githubUrl,
  ]
    .map((item) => item.trim())
    .filter(Boolean)
    .join(' | ');
}

function sectionHeading(doc: PDFKit.PDFDocument, title: string): void {
  ensureSpace(doc, 38);
  doc.moveDown(0.8);
  doc.fillColor(INK);
  drawText(doc, title.toUpperCase(), 'bold', { fontSize: 10, characterSpacing: 0.6 });
  doc.fillColor(BODY);
  const y = doc.y + 4;
  doc
    .moveTo(PAGE.left, y)
    .lineTo(doc.page.width - PAGE.right, y)
    .lineWidth(1)
    .strokeColor(INK)
    .stroke();
  doc.strokeColor(BODY);
  doc.y = y + 9;
}

function entryHeading(doc: PDFKit.PDFDocument, title: string, right = ''): void {
  const width = pageWidth(doc);
  const rightWidth = right ? Math.min(112, width * 0.32) : 0;
  const titleWidth = width - rightWidth - (right ? 8 : 0);
  const titleHeight = blockHeight(doc, title, 10, titleWidth);
  const rightHeight = right ? blockHeight(doc, right, 9, rightWidth) : 0;
  ensureSpace(doc, Math.max(23, titleHeight, rightHeight) + 18);
  const y = doc.y;
  drawText(doc, title, 'bold', { x: PAGE.left, y, width: titleWidth, fontSize: 10, lineGap: 1 });
  const nextY = doc.y;
  if (right) {
    drawText(doc, right, 'regular', {
      x: PAGE.left + width - rightWidth,
      y,
      width: rightWidth,
      align: 'right',
      fontSize: 9,
    });
  }
  doc.y = Math.max(nextY, y + 13) + 2;
}

function secondary(doc: PDFKit.PDFDocument, value: string): void {
  if (!value) return;
  drawText(doc, value, 'regular', { fontSize: 9, lineGap: 1 });
  doc.moveDown(0.12);
}

function bullets(doc: PDFKit.PDFDocument, value: unknown): void {
  const lines =
    typeof value === 'string'
      ? value
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
  for (const line of lines) {
    const width = pageWidth(doc) - 12;
    ensureSpace(doc, 14);
    drawText(doc, `• ${line}`, 'regular', { x: PAGE.left + 10, width, fontSize: 9, lineGap: 1 });
  }
}

function drawEducation(doc: PDFKit.PDFDocument, content: CvContent): void {
  for (const item of content.education) {
    const levels: Record<string, string> = {
      SSC: 'SSC',
      O_LEVEL: 'O Level',
      HSC: 'HSC',
      A_LEVEL: 'A Level',
      DIPLOMA: 'Diploma',
      BACHELOR: 'Bachelor',
      MASTER: 'Master',
      MBA: 'MBA / EMBA',
      PHD: 'PhD',
    };
    const level = String(item.level ?? '');
    const title = [item.degree, item.major].filter(Boolean).join(', ') || levels[level] || level;
    const result = resultLabel(item);
    const secondaryLine = [item.institute, result].filter(Boolean).join(' | ');
    const thesis = String(item.thesis ?? '').trim();
    const estimate =
      28 +
      blockHeight(doc, secondaryLine, 9, pageWidth(doc)) +
      (thesis ? blockHeight(doc, `Thesis: ${thesis}`, 9, pageWidth(doc)) : 0);
    if (estimate <= doc.page.height - PAGE.top - PAGE.bottom) ensureSpace(doc, estimate);
    entryHeading(doc, title, item.passingYear == null ? '' : String(item.passingYear));
    secondary(doc, secondaryLine);
    if (thesis) secondary(doc, `Thesis: ${thesis}`);
    doc.moveDown(0.45);
  }
}

function drawExperience(doc: PDFKit.PDFDocument, content: CvContent): void {
  const employmentTypes: Record<string, string> = {
    FULL_TIME: 'Full-time',
    PART_TIME: 'Part-time',
    INTERNSHIP: 'Internship',
    FREELANCE: 'Freelance',
    CONTRACT: 'Contract',
  };
  for (const item of content.experience) {
    const title = [item.role, item.company].filter(Boolean).join(', ');
    const start = formatMonth(item.startMonth);
    const end = item.isCurrent ? 'Present' : formatMonth(item.endMonth);
    const dates = [start, end].filter(Boolean).join(' - ');
    entryHeading(doc, title, dates);
    const employmentType = String(item.employmentType ?? '');
    secondary(
      doc,
      [employmentTypes[employmentType] || employmentType, item.location]
        .filter(Boolean)
        .join(' | '),
    );
    bullets(doc, item.description);
    doc.moveDown(0.45);
  }
}

function drawProjects(doc: PDFKit.PDFDocument, content: CvContent): void {
  for (const item of content.projects) {
    entryHeading(doc, [item.name, item.techStack].filter(Boolean).join(' | '));
    secondary(doc, item.url ?? '');
    bullets(doc, item.description);
    doc.moveDown(0.45);
  }
}

function drawSimpleEntries(
  doc: PDFKit.PDFDocument,
  entries: Array<Record<string, string | boolean | number | null>>,
  titleKey: string,
  detailKeys: string[],
  rightKey: string,
  descriptionKey?: string,
): void {
  for (const item of entries) {
    entryHeading(
      doc,
      [item[titleKey], ...detailKeys.map((key) => item[key])].filter(Boolean).join(', '),
      String(item[rightKey] ?? ''),
    );
    if (descriptionKey) bullets(doc, item[descriptionKey]);
    doc.moveDown(0.45);
  }
}

function drawSection(doc: PDFKit.PDFDocument, section: string, content: CvContent): void {
  switch (section) {
    case 'summary':
      secondary(doc, content.summary);
      break;
    case 'education':
      drawEducation(doc, content);
      break;
    case 'experience':
      drawExperience(doc, content);
      break;
    case 'projects':
      drawProjects(doc, content);
      break;
    case 'skills':
      secondary(doc, content.skills.join(', '));
      break;
    case 'languages':
      secondary(doc, content.languages.join(', '));
      break;
    case 'achievements':
      bullets(doc, content.achievements);
      break;
    case 'references':
      secondary(doc, content.referencesText);
      break;
    case 'certifications':
      drawSimpleEntries(doc, content.certifications, 'name', ['issuer'], 'year');
      break;
    case 'activities':
      drawSimpleEntries(doc, content.activities, 'role', ['organisation'], 'period', 'description');
      break;
    case 'publications':
      drawSimpleEntries(doc, content.publications, 'title', ['venue'], 'year');
      break;
  }
}

export function createCvPdf(cv: Cv): PDFKit.PDFDocument {
  const doc = new PDFDocument({ size: 'A4', margins: PAGE, bufferPages: false, compress: true });
  const content = cv.content as unknown as CvContent;
  doc.info = {
    Title: cv.title,
    Author: content.fullName || 'Career Agent user',
    Producer: 'Career Agent',
    CreationDate: new Date(),
    ModDate: new Date(),
  };
  doc.registerFont('NotoRegular', FONTS.regular);
  doc.registerFont('NotoBold', FONTS.bold);
  doc.registerFont('NotoItalic', FONTS.italic);
  doc.registerFont('NotoBengali', FONTS.bengali);

  doc.fillColor(INK);
  drawText(doc, content.fullName, 'bold', { fontSize: 24, lineGap: 2 });
  doc.fillColor(BODY);
  if (content.headline) {
    doc.fillColor(ACCENT);
    drawText(doc, content.headline, 'regular', { fontSize: 12 });
    doc.fillColor(BODY);
  }
  const contact = contactLine(content);
  if (contact) drawText(doc, contact, 'regular', { fontSize: 8.5, lineGap: 1 });
  doc.moveDown(0.5);

  const background = cv.background;
  const order = sectionsForCv(background, cv.hiddenSections, content);
  for (const section of order) {
    sectionHeading(doc, sectionTitle(section, background));
    drawSection(doc, section, content);
  }
  doc.end();
  return doc;
}

export async function renderCvPdf(cv: Cv): Promise<Buffer> {
  const doc = createCvPdf(cv);
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
}
