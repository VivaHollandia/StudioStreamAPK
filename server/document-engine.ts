import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AlignmentType,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { marked } from 'marked';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { DocumentFormat } from '../src/lib/types';
import { sanitizeDownloadFilename, sanitizeFilename } from '../src/lib/validation';
import { binaryExistsOnDisk, resolveFfmpegBin, resolveFfprobeBin } from './binaries';
import { MEDIA_DIR } from './db';
import { resolveSafePath } from './security';
import { buildZipArchive } from './zip-utils';

const FFMPEG_BIN = resolveFfmpegBin();
const FFPROBE_BIN = resolveFfprobeBin();
const GS_BIN = process.env.GS_PATH || 'gs';

function hasBinary(bin: string, arg = '-version'): boolean {
  try {
    const res = spawnSync(bin, [arg], { shell: false, timeout: 6000, stdio: 'ignore' });
    return res.status === 0;
  } catch {
    return false;
  }
}

function hasBinaryAsync(bin: string, arg = '-version'): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, [arg], { shell: false, stdio: 'ignore' });
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish(false);
      }, 6000);
      child.once('error', () => finish(false));
      child.once('close', (code) => finish(code === 0));
    } catch {
      resolve(false);
    }
  });
}

// Instant startup: detect binaries on disk/PATH in <1ms without synchronous subprocesses
export const DOC_ENGINE_CAPABILITIES = {
  ffmpeg: binaryExistsOnDisk(FFMPEG_BIN),
  ghostscript: binaryExistsOnDisk(GS_BIN),
};

export function warmDocCapabilitiesAsync(): Promise<void> {
  return Promise.all([
    hasBinaryAsync(FFMPEG_BIN, '-version').then((ok) => {
      DOC_ENGINE_CAPABILITIES.ffmpeg = ok;
    }),
    hasBinaryAsync(GS_BIN, '--version').then((ok) => {
      DOC_ENGINE_CAPABILITIES.ghostscript = ok;
    }),
  ]).then(() => {});
}

export const SPREADSHEET_EXTS = new Set(['xlsx', 'csv', 'tsv', 'json']);
export const DOC_TEXT_EXTS = new Set(['docx', 'pdf', 'txt', 'md', 'html', 'htm']);
export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'tif', 'gif', 'ico', 'svg']);

export interface ParsedSheet {
  name: string;
  rows: string[][];
}

export interface DocumentConversionOptions {
  sourceFilename: string;
  sourceFilenames?: string[];
  targetFormat: DocumentFormat;
  imageQuality?: number;
  imageWidth?: number;
  imageHeight?: number;
  imageUpscaleFactor?: 1 | 2 | 3 | 4;
  imageEnhanceSharpness?: boolean;
  imageCompress?: boolean;
  imageStripMetadata?: boolean;
  pdfOrientation?: 'auto' | 'portrait' | 'landscape';
  mergeIntoSingleOutput?: boolean;
  outputBaseName?: string;
  onProgress?: (progress: number, stage: string) => void;
}

function normalizeSourceFormat(filename: string): DocumentFormat {
  const ext = path.extname(filename).replace('.', '').toLowerCase();
  if (ext === 'jpeg') return 'jpg';
  if (ext === 'tif') return 'tiff';
  if (ext === 'htm') return 'html';
  return ext as DocumentFormat;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&');
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function indexToColumnLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

/**
 * Parses an OOXML .xlsx buffer into sheets & rows using JSZip (zero native deps).
 */
export async function parseXlsxBuffer(buffer: Buffer): Promise<ParsedSheet[]> {
  const zip = await JSZip.loadAsync(buffer);

  const sharedStrings: string[] = [];
  const sharedStringsFile = zip.file('xl/sharedStrings.xml');
  if (sharedStringsFile) {
    const xml = await sharedStringsFile.async('string');
    const siMatches = xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
    for (const match of siMatches) {
      const inner = match[1];
      const textParts: string[] = [];
      for (const tMatch of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
        textParts.push(unescapeXml(tMatch[1]));
      }
      sharedStrings.push(textParts.join(''));
    }
  }

  // Resolve sheet names & target paths via workbook.xml + rels
  const sheetTargets: Array<{ name: string; path: string }> = [];
  const workbookXml = await zip.file('xl/workbook.xml')?.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');

  if (workbookXml) {
    const relMap = new Map<string, string>();
    if (relsXml) {
      for (const r of relsXml.matchAll(/<Relationship\b([^>]+)\/>/g)) {
        const attrs = r[1];
        const id = attrs.match(/Id="([^"]+)"/)?.[1];
        const target = attrs.match(/Target="([^"]+)"/)?.[1];
        if (id && target) {
          const normalized = target.startsWith('/')
            ? target.slice(1)
            : target.startsWith('xl/')
              ? target
              : `xl/${target.replace(/^\.\//, '')}`;
          relMap.set(id, normalized);
        }
      }
    }

    let idx = 1;
    for (const s of workbookXml.matchAll(/<sheet\b([^>]+)\/?>/g)) {
      const attrs = s[1];
      const name = unescapeXml(attrs.match(/name="([^"]+)"/)?.[1] || `Sheet${idx}`);
      const rId = attrs.match(/r:id="([^"]+)"/)?.[1];
      const resolvedPath = (rId && relMap.get(rId)) || `xl/worksheets/sheet${idx}.xml`;
      if (zip.file(resolvedPath)) {
        sheetTargets.push({ name, path: resolvedPath });
      }
      idx += 1;
    }
  }

  if (sheetTargets.length === 0) {
    const fallbackSheets = Object.keys(zip.files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    fallbackSheets.forEach((p, idx) => sheetTargets.push({ name: `Sheet${idx + 1}`, path: p }));
  }

  const sheets: ParsedSheet[] = [];
  for (const target of sheetTargets) {
    const xml = await zip.file(target.path)?.async('string');
    if (!xml) continue;
    const rows: string[][] = [];

    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const rowXml = rowMatch[1];
      const rowCells: string[] = [];
      let nextCol = 0;

      for (const cellMatch of rowXml.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cellMatch[1];
        const body = cellMatch[2] || '';
        const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
        const type = attrs.match(/\bt="([^"]+)"/)?.[1] || 'n';
        const colIdx = ref ? columnLettersToIndex(ref) : nextCol;
        nextCol = colIdx + 1;

        while (rowCells.length <= colIdx) rowCells.push('');

        let val = '';
        if (type === 'inlineStr') {
          const tParts = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) =>
            unescapeXml(m[1])
          );
          val = tParts.join('');
        } else {
          const rawV = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? '';
          if (type === 's') {
            const strIdx = Number(rawV);
            val = Number.isInteger(strIdx) && sharedStrings[strIdx] !== undefined ? sharedStrings[strIdx] : '';
          } else if (type === 'b') {
            val = rawV === '1' ? 'TRUE' : 'FALSE';
          } else {
            val = unescapeXml(rawV);
          }
        }

        rowCells[colIdx] = val;
      }

      if (rowCells.some((c) => c !== '')) {
        rows.push(rowCells);
      }
    }

    sheets.push({ name: target.name, rows });
  }

  return sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [] }];
}

/**
 * Generates a clean standards-compliant OOXML .xlsx workbook buffer (pure JS via JSZip).
 */
export async function buildXlsxBuffer(sheetsInput: ParsedSheet[]): Promise<Buffer> {
  const sheets = sheetsInput.length > 0 ? sheetsInput : [{ name: 'Sheet1', rows: [['Empty']] }];
  const zip = new JSZip();

  const sharedStrings: string[] = [];
  const sharedMap = new Map<string, number>();
  const getStringIdx = (val: string): number => {
    const existing = sharedMap.get(val);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(val);
    sharedMap.set(val, idx);
    return idx;
  };

  const sheetFiles: Array<{ name: string; relId: string; sheetId: number; xml: string }> = [];

  for (let sIdx = 0; sIdx < sheets.length; sIdx += 1) {
    const rawName = (sheets[sIdx].name || `Sheet${sIdx + 1}`)
      .replace(/[\\/*?:[\]]/g, ' ')
      .trim()
      .slice(0, 31) || `Sheet${sIdx + 1}`;
    const rows = sheets[sIdx].rows;

    const rowXmls: string[] = [];
    for (let r = 0; r < rows.length; r += 1) {
      const cells = rows[r] || [];
      const cellXmls: string[] = [];
      for (let c = 0; c < cells.length; c += 1) {
        const raw = cells[c] ?? '';
        const text = String(raw);
        if (text === '') continue;
        const ref = `${indexToColumnLetters(c)}${r + 1}`;
        const styleAttr = r === 0 ? ' s="1"' : '';
        const trimmed = text.trim();
        const isNumber =
          trimmed.length > 0 &&
          trimmed.length <= 16 &&
          /^-?\d+(?:\.\d+)?$/.test(trimmed) &&
          !(trimmed.length > 1 && trimmed.startsWith('0') && !trimmed.startsWith('0.'));

        if (isNumber && r > 0) {
          cellXmls.push(`<c r="${ref}"${styleAttr}><v>${trimmed}</v></c>`);
        } else {
          const sId = getStringIdx(text);
          cellXmls.push(`<c r="${ref}" t="s"${styleAttr}><v>${sId}</v></c>`);
        }
      }
      rowXmls.push(`<row r="${r + 1}">${cellXmls.join('')}</row>`);
    }

    const worksheetXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<sheetData>${rowXmls.join('')}</sheetData>` +
      `</worksheet>`;

    sheetFiles.push({
      name: rawName,
      relId: `rId${sIdx + 1}`,
      sheetId: sIdx + 1,
      xml: worksheetXml,
    });
  }

  const contentTypesOverrides = sheetFiles
    .map(
      (s) =>
        `<Override PartName="/xl/worksheets/sheet${s.sheetId}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
      `${contentTypesOverrides}` +
      `</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`
  );

  const wbSheetsXml = sheetFiles
    .map(
      (s) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${s.sheetId}" r:id="${s.relId}"/>`
    )
    .join('');

  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${wbSheetsXml}</sheets>` +
      `</workbook>`
  );

  const wbRelsXml = sheetFiles
    .map(
      (s) =>
        `<Relationship Id="${s.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.sheetId}.xml"/>`
    )
    .join('');

  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `${wbRelsXml}` +
      `<Relationship Id="rId${sheetFiles.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId${sheetFiles.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
      `</Relationships>`
  );

  zip.file(
    'xl/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>` +
      `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>` +
      `</styleSheet>`
  );

  const siXml = sharedStrings
    .map((str) => `<si><t xml:space="preserve">${escapeXml(str)}</t></si>`)
    .join('');

  zip.file(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
      `${siXml}` +
      `</sst>`
  );

  for (const sheet of sheetFiles) {
    zip.file(`xl/worksheets/sheet${sheet.sheetId}.xml`, sheet.xml);
  }

  return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function parseDelimitedText(raw: string, delimiter: ',' | '\t'): string[][] {
  const input = raw.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export function serializeDelimitedText(rows: string[][], delimiter: ',' | '\t'): string {
  return rows
    .map((row) =>
      row
        .map((val) => {
          const text = String(val ?? '');
          if (
            text.includes('"') ||
            text.includes(delimiter) ||
            text.includes('\n') ||
            text.includes('\r')
          ) {
            return `"${text.replace(/"/g, '""')}"`;
          }
          return text;
        })
        .join(delimiter)
    )
    .join('\n');
}

export function parseJsonToSheets(raw: string): { sheets: ParsedSheet[]; text: string } {
  const parsed = JSON.parse(raw) as unknown;

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { sheets: [{ name: 'Sheet1', rows: [['Empty']] }], text: '' };
    if (Array.isArray(parsed[0])) {
      const rows = parsed.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]));
      return {
        sheets: [{ name: 'Sheet1', rows }],
        text: rows.map((r) => r.join(' | ')).join('\n'),
      };
    }
    if (typeof parsed[0] === 'object' && parsed[0] !== null) {
      const keys = Array.from(
        new Set(parsed.flatMap((obj) => (obj && typeof obj === 'object' ? Object.keys(obj) : [])))
      );
      const rows: string[][] = [keys];
      for (const item of parsed) {
        const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        rows.push(
          keys.map((k) => {
            const v = rec[k];
            if (v === null || v === undefined) return '';
            return typeof v === 'object' ? JSON.stringify(v) : String(v);
          })
        );
      }
      return {
        sheets: [{ name: 'Data', rows }],
        text: JSON.stringify(parsed, null, 2),
      };
    }
    const rows = [['Value'], ...parsed.map((v) => [String(v)])];
    return { sheets: [{ name: 'Data', rows }], text: parsed.map(String).join('\n') };
  }

  if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.sheets)) {
      const sheets: ParsedSheet[] = rec.sheets.map((s: Record<string, unknown>, i: number) => ({
        name: String(s.name || `Sheet${i + 1}`),
        rows: Array.isArray(s.rows)
          ? (s.rows as unknown[][]).map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]))
          : [],
      }));
      return { sheets, text: JSON.stringify(parsed, null, 2) };
    }
    const rows = [['Key', 'Value'], ...Object.entries(rec).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')])];
    return { sheets: [{ name: 'Data', rows }], text: JSON.stringify(parsed, null, 2) };
  }

  return {
    sheets: [{ name: 'Data', rows: [['Value'], [String(parsed)]] }],
    text: String(parsed),
  };
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<td[^>]*>/gi, '\t')
    .replace(/<th[^>]*>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractHtmlTables(html: string): string[][] {
  const rows: string[][] = [];
  for (const trMatch of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: string[] = [];
    for (const cellMatch of trMatch[1].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)) {
      cells.push(stripHtmlTags(cellMatch[1]).replace(/\s+/g, ' ').trim());
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

function textToRows(text: string): string[][] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [['Content']];
  const looksDelimited = lines.some((l) => l.includes('\t') || l.includes(' | '));
  if (looksDelimited) {
    return lines.map((l) =>
      (l.includes('\t') ? l.split('\t') : l.split(/\s*\|\s*/)).map((c) => c.trim())
    );
  }
  return [['Line', 'Content'], ...lines.map((l, idx) => [String(idx + 1), l])];
}

function sheetsToJsonPayload(sheets: ParsedSheet[]): unknown {
  if (sheets.length === 1) {
    const rows = sheets[0].rows;
    if (rows.length >= 2) {
      const headers = rows[0].map((h, i) => h.trim() || `col_${i + 1}`);
      return rows.slice(1).map((r) => {
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => {
          obj[h] = r[i] ?? '';
        });
        return obj;
      });
    }
    return rows;
  }
  return {
    sheets: sheets.map((s) => ({
      name: s.name,
      rows: s.rows,
    })),
  };
}

function sheetsToMarkdown(sheets: ParsedSheet[]): string {
  return sheets
    .map((sheet) => {
      const rows = sheet.rows;
      if (rows.length === 0) return `## ${sheet.name}\n\n_(empty)_`;
      const maxCols = Math.max(...rows.map((r) => r.length), 1);
      const padRow = (r: string[]) =>
        Array.from({ length: maxCols }, (_, i) => (r[i] ?? '').replace(/\|/g, '\\|').trim());
      const header = padRow(rows[0]);
      const sep = header.map(() => '---');
      const body = rows.slice(1).map(padRow);
      return [
        `## ${sheet.name}`,
        '',
        `| ${header.join(' | ')} |`,
        `| ${sep.join(' | ')} |`,
        ...body.map((r) => `| ${r.join(' | ')} |`),
      ].join('\n');
    })
    .join('\n\n');
}

function sheetsToHtmlDocument(title: string, sheets: ParsedSheet[]): string {
  const sections = sheets
    .map((sheet) => {
      const rows = sheet.rows;
      if (rows.length === 0) return `<h2>${escapeXml(sheet.name)}</h2><p>Empty sheet</p>`;
      const head = rows[0]
        .map((c) => `<th>${escapeXml(c)}</th>`)
        .join('');
      const body = rows
        .slice(1)
        .map(
          (r) =>
            `<tr>${r.map((c) => `<td>${escapeXml(c)}</td>`).join('')}</tr>`
        )
        .join('');
      return `<h2>${escapeXml(sheet.name)}</h2><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeXml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 960px; margin: 2rem auto; padding: 0 1.5rem; color: #0f172a; line-height: 1.6; }
  h1 { font-size: 1.6rem; margin-bottom: 1.2rem; }
  h2 { font-size: 1.15rem; margin-top: 1.8rem; color: #1e3a8a; }
  table { width: 100%; border-collapse: collapse; margin: 0.75rem 0 1.5rem; font-size: 0.9rem; }
  th, td { border: 1px solid #cbd5e1; padding: 0.5rem 0.7rem; text-align: left; }
  th { background: #1e3a8a; color: #ffffff; font-weight: 600; }
  tr:nth-child(even) td { background: #f8fafc; }
</style>
</head>
<body>
<h1>${escapeXml(title)}</h1>
${sections}
</body>
</html>`;
}

function textToHtmlDocument(title: string, text: string): string {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeXml(p).replace(/\n/g, '<br />')}</p>`)
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeXml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 820px; margin: 2.5rem auto; padding: 0 1.5rem; color: #0f172a; line-height: 1.7; }
  h1 { font-size: 1.6rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.6rem; }
  p { margin: 0.85rem 0; }
</style>
</head>
<body>
<h1>${escapeXml(title)}</h1>
${paragraphs || '<p></p>'}
</body>
</html>`;
}

/**
 * Extracts text & structured lines from a PDF buffer using pdfjs-dist (pure JS legacy build).
 */
export async function readPdfBuffer(buffer: Buffer): Promise<{
  pageCount: number;
  pages: string[];
  fullText: string;
  rows: string[][];
}> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const workerCandidates = [
    path.resolve(typeof __dirname !== 'undefined' ? __dirname : process.cwd(), 'pdf.worker.mjs'),
    path.resolve(process.cwd(), 'dist-server/pdf.worker.mjs'),
    path.resolve(process.cwd(), 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'),
  ];
  const workerPath = workerCandidates.find((p) => fs.existsSync(p));
  if (workerPath && pdfjs.GlobalWorkerOptions) {
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  }

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    verbosity: 0,
  });

  const pdf = await loadingTask.promise;
  const pages: string[] = [];
  const allRows: string[][] = [];

  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const linesByY = new Map<number, Array<{ x: number; str: string }>>();

    for (const rawItem of content.items) {
      const item = rawItem as { str?: string; transform?: number[] };
      if (!item.str || !item.str.trim()) continue;
      const x = Math.round(item.transform?.[4] ?? 0);
      const y = Math.round((item.transform?.[5] ?? 0) / 3) * 3;
      const arr = linesByY.get(y) || [];
      arr.push({ x, str: item.str });
      linesByY.set(y, arr);
    }

    const sortedYs = [...linesByY.keys()].sort((a, b) => b - a);
    const pageLines: string[] = [];
    for (const y of sortedYs) {
      const items = (linesByY.get(y) || []).sort((a, b) => a.x - b.x);
      const cols: string[] = [];
      let current = '';
      let prevX = -999;
      for (const it of items) {
        if (prevX >= 0 && it.x - prevX > 28 && current.trim()) {
          cols.push(current.trim());
          current = it.str;
        } else {
          current = current ? `${current} ${it.str}` : it.str;
        }
        prevX = it.x + it.str.length * 4;
      }
      if (current.trim()) cols.push(current.trim());
      if (cols.length > 0) {
        allRows.push(cols);
        pageLines.push(cols.join('  '));
      }
    }

    pages.push(pageLines.join('\n'));
  }

  return {
    pageCount: pdf.numPages,
    pages,
    fullText: pages.map((txt, idx) => `--- Page ${idx + 1} ---\n${txt}`).join('\n\n'),
    rows: allRows.length > 0 ? allRows : [['Page', 'Content'], ...pages.map((txt, idx) => [String(idx + 1), txt])],
  };
}

/**
 * Normalizes strings safely for standard Type1 PDF fonts (WinAnsi encoding).
 */
function toSafePdfText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

function wrapTextLines(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const words = rawLine.split(/\s+/);
    let line = '';
    for (const w of words) {
      if (!w) continue;
      if ((line ? `${line} ${w}` : w).length <= maxChars) {
        line = line ? `${line} ${w}` : w;
      } else {
        if (line) out.push(line);
        if (w.length > maxChars) {
          for (let i = 0; i < w.length; i += maxChars) {
            out.push(w.slice(i, i + maxChars));
          }
          line = '';
        } else {
          line = w;
        }
      }
    }
    if (line || rawLine.trim() === '') out.push(line);
  }
  return out;
}

/**
 * Builds a genuine multi-page PDF document from spreadsheets, text/Word, or images via pdf-lib.
 */
async function buildPdfBuffer(params: {
  title: string;
  sheets?: ParsedSheet[];
  text?: string;
  imagePngBuffers?: Buffer[];
  orientation?: 'auto' | 'portrait' | 'landscape';
}): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  if (params.imagePngBuffers && params.imagePngBuffers.length > 0) {
    for (const imgBuf of params.imagePngBuffers) {
      const embedded = await pdfDoc.embedPng(imgBuf);
      const dims = embedded.scale(1);
      const isLandscape =
        params.orientation === 'landscape' ||
        (params.orientation !== 'portrait' && dims.width > dims.height);
      const pageW = isLandscape ? 841.89 : 595.28;
      const pageH = isLandscape ? 595.28 : 841.89;
      const margin = 32;
      const maxW = pageW - margin * 2;
      const maxH = pageH - margin * 2;
      const scale = Math.min(maxW / dims.width, maxH / dims.height, 1);
      const drawW = dims.width * scale;
      const drawH = dims.height * scale;

      const page = pdfDoc.addPage([pageW, pageH]);
      page.drawImage(embedded, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
    return Buffer.from(await pdfDoc.save());
  }

  if (params.sheets && params.sheets.length > 0) {
    for (const sheet of params.sheets) {
      const rows = sheet.rows.length > 0 ? sheet.rows : [['Empty']];
      const maxCols = Math.max(...rows.map((r) => r.length), 1);
      const isLandscape =
        params.orientation === 'landscape' ||
        (params.orientation !== 'portrait' && maxCols >= 5);
      const pageW = isLandscape ? 841.89 : 595.28;
      const pageH = isLandscape ? 595.28 : 841.89;
      const margin = 36;
      const tableW = pageW - margin * 2;
      const colW = tableW / maxCols;
      const rowH = 22;

      let page = pdfDoc.addPage([pageW, pageH]);
      let y = pageH - margin;

      const drawTitleAndHeader = () => {
        page.drawText(toSafePdfText(`${params.title} — ${sheet.name}`).slice(0, 95), {
          x: margin,
          y: y - 14,
          size: 13,
          font: boldFont,
          color: rgb(0.06, 0.09, 0.16),
        });
        y -= 30;
      };

      drawTitleAndHeader();

      for (let r = 0; r < rows.length; r += 1) {
        if (y - rowH < margin + 16) {
          page = pdfDoc.addPage([pageW, pageH]);
          y = pageH - margin;
          drawTitleAndHeader();
        }

        const isHeader = r === 0;
        if (isHeader) {
          page.drawRectangle({
            x: margin,
            y: y - rowH,
            width: tableW,
            height: rowH,
            color: rgb(0.12, 0.23, 0.54),
          });
        } else if (r % 2 === 0) {
          page.drawRectangle({
            x: margin,
            y: y - rowH,
            width: tableW,
            height: rowH,
            color: rgb(0.97, 0.98, 0.99),
          });
        }

        const maxCellChars = Math.max(6, Math.floor(colW / 5.5));
        for (let c = 0; c < maxCols; c += 1) {
          const val = toSafePdfText(String(rows[r][c] ?? '')).slice(0, maxCellChars);
          page.drawRectangle({
            x: margin + c * colW,
            y: y - rowH,
            width: colW,
            height: rowH,
            borderColor: rgb(0.82, 0.86, 0.91),
            borderWidth: 0.5,
          });
          page.drawText(val, {
            x: margin + c * colW + 5,
            y: y - 15,
            size: 8.5,
            font: isHeader ? boldFont : font,
            color: isHeader ? rgb(1, 1, 1) : rgb(0.1, 0.14, 0.22),
          });
        }
        y -= rowH;
      }
    }
    return Buffer.from(await pdfDoc.save());
  }

  // Prose / text / markdown / docx -> PDF
  const pageW = params.orientation === 'landscape' ? 841.89 : 595.28;
  const pageH = params.orientation === 'landscape' ? 595.28 : 841.89;
  const margin = 48;
  let page = pdfDoc.addPage([pageW, pageH]);
  let y = pageH - margin;

  page.drawText(toSafePdfText(params.title).slice(0, 85), {
    x: margin,
    y: y - 16,
    size: 16,
    font: boldFont,
    color: rgb(0.06, 0.09, 0.16),
  });
  y -= 38;

  const lines = wrapTextLines(toSafePdfText(params.text || ''), params.orientation === 'landscape' ? 115 : 82);
  for (const line of lines) {
    if (y < margin + 18) {
      page = pdfDoc.addPage([pageW, pageH]);
      y = pageH - margin;
    }
    if (line.trim()) {
      page.drawText(line, {
        x: margin,
        y,
        size: 10.5,
        font,
        color: rgb(0.12, 0.16, 0.23),
      });
    }
    y -= 15.5;
  }

  return Buffer.from(await pdfDoc.save());
}

/**
 * Generates a genuine Word .docx buffer from tables, text, or images.
 */
async function buildDocxOutputBuffer(params: {
  title: string;
  sheets?: ParsedSheet[];
  text?: string;
  imagePngBuffers?: Buffer[];
}): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({
      text: params.title,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 200 },
    }),
  ];

  if (params.imagePngBuffers && params.imagePngBuffers.length > 0) {
    for (const imgBuf of params.imagePngBuffers) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [
            new ImageRun({
              type: 'png',
              data: imgBuf,
              transformation: {
                width: 520,
                height: 360,
              },
            }),
          ],
          spacing: { after: 240 },
        })
      );
    }
  } else if (params.sheets && params.sheets.length > 0) {
    for (const sheet of params.sheets) {
      children.push(
        new Paragraph({
          text: sheet.name,
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 180, after: 120 },
        })
      );
      const rows = sheet.rows.length > 0 ? sheet.rows : [['Empty']];
      const maxCols = Math.max(...rows.map((r) => r.length), 1);
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: rows.map(
            (r, rIdx) =>
              new TableRow({
                children: Array.from({ length: maxCols }, (_, cIdx) => {
                  const text = String(r[cIdx] ?? '');
                  return new TableCell({
                    shading: rIdx === 0 ? { fill: '1E3A8A' } : undefined,
                    children: [
                      new Paragraph({
                        children: [
                          new TextRun({
                            text,
                            bold: rIdx === 0,
                            color: rIdx === 0 ? 'FFFFFF' : '0F172A',
                            size: 20,
                          }),
                        ],
                      }),
                    ],
                  });
                }),
              })
          ),
        })
      );
    }
  } else {
    const lines = (params.text || '').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('### ')) {
        children.push(new Paragraph({ text: trimmed.slice(4), heading: HeadingLevel.HEADING_3 }));
      } else if (trimmed.startsWith('## ')) {
        children.push(new Paragraph({ text: trimmed.slice(3), heading: HeadingLevel.HEADING_2 }));
      } else if (trimmed.startsWith('# ')) {
        children.push(new Paragraph({ text: trimmed.slice(2), heading: HeadingLevel.HEADING_1 }));
      } else {
        children.push(
          new Paragraph({
            children: [new TextRun({ text: line, size: 22 })],
            spacing: { after: 120 },
          })
        );
      }
    }
  }

  const doc = new Document({
    sections: [{ children }],
  });

  return await Packer.toBuffer(doc);
}

/**
 * Wraps a PNG buffer inside a standard Windows multi-compat .ico container.
 */
export function wrapPngAsIco(pngBuffer: Buffer, width = 128, height = 128): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type 1 = ICO
  header.writeUInt16LE(1, 4); // Image count

  const dir = Buffer.alloc(16);
  dir.writeUInt8(width >= 256 ? 0 : width, 0);
  dir.writeUInt8(height >= 256 ? 0 : height, 1);
  dir.writeUInt8(0, 2); // Color palette
  dir.writeUInt8(0, 3); // Reserved
  dir.writeUInt16LE(1, 4); // Color planes
  dir.writeUInt16LE(32, 6); // Bits per pixel
  dir.writeUInt32LE(pngBuffer.length, 8);
  dir.writeUInt32LE(22, 12); // Offset

  return Buffer.concat([header, dir, pngBuffer]);
}

export function computeUpscaledDimensions(
  srcWidth: number,
  srcHeight: number,
  factor: 1 | 2 | 3 | 4,
  maxDimension = 8000
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  if (factor <= 1) return { width: safeW, height: safeH };
  const rawW = safeW * factor;
  const rawH = safeH * factor;
  const clampScale = Math.min(1, maxDimension / rawW, maxDimension / rawH);
  return {
    width: Math.max(1, Math.round(rawW * clampScale)),
    height: Math.max(1, Math.round(rawH * clampScale)),
  };
}

function probeImageDimensions(imagePath: string): { width: number; height: number } | null {
  try {
    const res = spawnSync(
      FFPROBE_BIN,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=s=x:p=0',
        imagePath,
      ],
      { shell: false, timeout: 8000, encoding: 'utf8' }
    );
    if (res.status !== 0 || !res.stdout) return null;
    const match = res.stdout.trim().match(/^(\d+)x(\d+)/);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width > 0 && height > 0) return { width, height };
    return null;
  } catch {
    return null;
  }
}

function formatCompactSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function runFfmpegImageConvert(params: {
  inputPath: string;
  outputPath: string;
  targetFormat: DocumentFormat;
  quality?: number;
  width?: number;
  height?: number;
  upscaleFactor?: 1 | 2 | 3 | 4;
  enhanceSharpness?: boolean;
  compress?: boolean;
  stripMetadata?: boolean;
}): { outputDimensions?: { width: number; height: number } } {
  let effectiveInputPath = params.inputPath;
  let tempExtractedPng: string | null = null;

  // If input is .ico and contains an embedded PNG payload, extract PNG directly for universal FFmpeg compat
  if (path.extname(params.inputPath).toLowerCase() === '.ico') {
    const raw = fs.readFileSync(params.inputPath);
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const idx = raw.indexOf(pngSig);
    if (idx >= 0) {
      tempExtractedPng = path.join(os.tmpdir(), `studystream_ico_${Date.now()}.png`);
      fs.writeFileSync(tempExtractedPng, raw.subarray(idx));
      effectiveInputPath = tempExtractedPng;
    }
  }

  try {
    const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-i', effectiveInputPath];

    const filters: string[] = [];
    const factor = params.upscaleFactor && params.upscaleFactor > 1 ? params.upscaleFactor : 1;
    let outputDimensions: { width: number; height: number } | undefined;

    if (params.width || params.height) {
      const w = params.width ?? -1;
      const h = params.height ?? -1;
      filters.push(`scale=${w}:${h}:flags=lanczos`);
    } else if (factor > 1 && params.targetFormat !== 'ico') {
      const probed = probeImageDimensions(effectiveInputPath);
      if (probed) {
        const nextDims = computeUpscaledDimensions(probed.width, probed.height, factor);
        outputDimensions = nextDims;
        filters.push(`scale=${nextDims.width}:${nextDims.height}:flags=lanczos`);
      } else {
        filters.push(`scale=iw*${factor}:ih*${factor}:flags=lanczos`);
      }
    } else if (params.targetFormat === 'ico') {
      filters.push('scale=128:128:flags=lanczos');
    }

    if (params.enhanceSharpness) {
      filters.push('unsharp=5:5:0.75:3:3:0.0');
    }

    const q = Math.min(100, Math.max(10, params.quality ?? (params.compress ? 75 : 90)));
    const usePngPaletteCompression =
      params.compress && params.targetFormat === 'png' && q < 92;

    if (usePngPaletteCompression) {
      const maxColors = q <= 40 ? 64 : q <= 65 ? 128 : 256;
      const preFilter = filters.length > 0 ? `${filters.join(',')},` : '';
      args.push(
        '-vf',
        `${preFilter}split[s0][s1];[s0]palettegen=max_colors=${maxColors}:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a`
      );
    } else if (filters.length > 0) {
      args.push('-vf', filters.join(','));
    }

    if (params.compress || params.stripMetadata) {
      args.push('-map_metadata', '-1');
    }

    if (params.targetFormat === 'jpg') {
      const qscale = Math.max(2, Math.min(31, Math.round(31 - (q / 100) * 29)));
      args.push('-pix_fmt', 'yuvj420p', '-q:v', String(qscale));
    } else if (params.targetFormat === 'webp') {
      args.push('-quality', String(q), '-compression_level', params.compress ? '6' : '4');
    } else if (params.targetFormat === 'png') {
      if (params.compress) {
        args.push('-compression_level', '9', '-pred', 'mixed');
      }
    } else if (params.targetFormat === 'tiff') {
      if (params.compress) {
        args.push('-compression_algo', 'deflate');
      }
    }

    args.push('-frames:v', '1', params.outputPath);

    const res = spawnSync(FFMPEG_BIN, args, {
      shell: false,
      timeout: 45_000,
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      throw new Error(res.stderr?.trim() || `FFmpeg image conversion failed (${res.status})`);
    }
    return { outputDimensions: outputDimensions || probeImageDimensions(params.outputPath) || undefined };
  } finally {
    if (tempExtractedPng && fs.existsSync(tempExtractedPng)) {
      fs.unlinkSync(tempExtractedPng);
    }
  }
}

function imageBufferToPngBuffer(
  sourcePath: string,
  options?: {
    width?: number;
    height?: number;
    upscaleFactor?: 1 | 2 | 3 | 4;
    enhanceSharpness?: boolean;
  }
): Buffer {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studystream_img_'));
  const tmpOut = path.join(tmpDir, 'frame.png');
  try {
    runFfmpegImageConvert({
      inputPath: sourcePath,
      outputPath: tmpOut,
      targetFormat: 'png',
      width: options?.width,
      height: options?.height,
      upscaleFactor: options?.upscaleFactor,
      enhanceSharpness: options?.enhanceSharpness,
    });
    return fs.readFileSync(tmpOut);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function renderPdfPagesToPngsWithGhostscript(pdfPath: string): Buffer[] {
  if (!hasBinary(GS_BIN, '--version')) {
    throw new Error(
      'Ghostscript (gs) is not installed on this machine to render PDF pages server-side. Use browser PDF rendering or install Ghostscript.'
    );
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studystream_pdfimg_'));
  try {
    const outPattern = path.join(tmpDir, 'page_%03d.png');
    const res = spawnSync(
      GS_BIN,
      [
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-sDEVICE=png16m',
        '-r150',
        `-sOutputFile=${outPattern}`,
        pdfPath,
      ],
      { shell: false, timeout: 60_000, encoding: 'utf8' }
    );
    if (res.status !== 0) {
      throw new Error(res.stderr?.trim() || 'Ghostscript failed to render PDF pages.');
    }
    const files = fs
      .readdirSync(tmpDir)
      .filter((f) => f.endsWith('.png'))
      .sort();
    return files.map((f) => fs.readFileSync(path.join(tmpDir, f)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Extracts normalized content (sheets, text, title, image buffers) from any supported file.
 */
async function loadNormalizedSource(sourcePath: string): Promise<{
  format: DocumentFormat;
  title: string;
  isImage: boolean;
  sheets?: ParsedSheet[];
  text?: string;
  html?: string;
  pdfPath?: string;
}> {
  const format = normalizeSourceFormat(sourcePath);
  const title = sanitizeDownloadFilename(path.parse(sourcePath).name, 'document').replace(/_/g, ' ');
  const rawBuf = fs.readFileSync(sourcePath);

  if (format === 'xlsx') {
    const sheets = await parseXlsxBuffer(rawBuf);
    const text = sheets
      .map((s) => `[${s.name}]\n` + s.rows.map((r) => r.join('\t')).join('\n'))
      .join('\n\n');
    return { format, title, isImage: false, sheets, text };
  }

  if (format === 'csv' || format === 'tsv') {
    const textRaw = rawBuf.toString('utf8');
    const rows = parseDelimitedText(textRaw, format === 'tsv' ? '\t' : ',');
    const sheets: ParsedSheet[] = [{ name: 'Sheet1', rows }];
    return { format, title, isImage: false, sheets, text: textRaw };
  }

  if (format === 'json') {
    const textRaw = rawBuf.toString('utf8');
    const { sheets, text } = parseJsonToSheets(textRaw);
    return { format, title, isImage: false, sheets, text };
  }

  if (format === 'docx') {
    const [{ value: rawText }, { value: html }] = await Promise.all([
      mammoth.extractRawText({ buffer: rawBuf }),
      mammoth.convertToHtml({ buffer: rawBuf }),
    ]);
    const htmlRows = extractHtmlTables(html);
    const rows = htmlRows.length > 0 ? htmlRows : textToRows(rawText);
    return {
      format,
      title,
      isImage: false,
      sheets: [{ name: 'Document', rows }],
      text: rawText.trim(),
      html,
    };
  }

  if (format === 'pdf') {
    const pdf = await readPdfBuffer(rawBuf);
    return {
      format,
      title,
      isImage: false,
      sheets: [{ name: 'PDF_Extract', rows: pdf.rows }],
      text: pdf.fullText.trim(),
      pdfPath: sourcePath,
    };
  }

  if (format === 'html') {
    const html = rawBuf.toString('utf8');
    const tableRows = extractHtmlTables(html);
    const plain = stripHtmlTags(html);
    return {
      format,
      title,
      isImage: false,
      sheets: [{ name: 'Table', rows: tableRows.length > 0 ? tableRows : textToRows(plain) }],
      text: plain,
      html,
    };
  }

  if (format === 'md' || format === 'txt' || format === 'svg') {
    const text = rawBuf.toString('utf8');
    return {
      format,
      title,
      isImage: format === 'svg',
      sheets: [{ name: 'Sheet1', rows: textToRows(text) }],
      text,
      html: format === 'md' ? String(marked.parse(text)) : undefined,
    };
  }

  if (IMAGE_EXTS.has(format)) {
    return { format, title, isImage: true };
  }

  throw new Error(`Unsupported source file format: .${format}`);
}

/**
 * Converts Excel, Word, PDF, Text/Markdown/HTML/JSON, or Images across supported formats.
 */
export async function executeDocumentOrImageConversion(
  options: DocumentConversionOptions
): Promise<{
  outputFilename: string;
  outputFiles: string[];
  sizeBytes: number;
  summary: string;
}> {
  const onProgress = options.onProgress || (() => {});
  const target = options.targetFormat;
  const sources =
    options.sourceFilenames && options.sourceFilenames.length > 0
      ? options.sourceFilenames
      : [options.sourceFilename];

  const stamp = Date.now().toString(36);
  const firstSrc = sources[0];
  const base = sanitizeFilename(
    options.outputBaseName || path.parse(firstSrc).name,
    'converted_doc'
  );

  onProgress(12, `Reading ${sources.length} source file${sources.length > 1 ? 's' : ''}...`);

  // Multi-image merge -> single PDF or single DOCX
  if (sources.length > 1 && (target === 'pdf' || target === 'docx') && options.mergeIntoSingleOutput) {
    const pngBuffers: Buffer[] = [];
    for (let i = 0; i < sources.length; i += 1) {
      const srcPath = resolveSafePath(MEDIA_DIR, path.basename(sources[i]));
      if (!fs.existsSync(srcPath)) {
        throw new Error(`Source file "${sources[i]}" was not found.`);
      }
      pngBuffers.push(
        imageBufferToPngBuffer(srcPath, {
          width: options.imageWidth,
          height: options.imageHeight,
          upscaleFactor: options.imageUpscaleFactor,
          enhanceSharpness: options.imageEnhanceSharpness,
        })
      );
      onProgress(20 + Math.round(((i + 1) / sources.length) * 45), `Processing image ${i + 1}/${sources.length}...`);
    }

    const outName = `${base}_merged_${stamp}.${target}`;
    const outPath = resolveSafePath(MEDIA_DIR, outName);
    const outBuf =
      target === 'pdf'
        ? await buildPdfBuffer({
            title: base,
            imagePngBuffers: pngBuffers,
            orientation: options.pdfOrientation,
          })
        : await buildDocxOutputBuffer({
            title: base,
            imagePngBuffers: pngBuffers,
          });
    fs.writeFileSync(outPath, outBuf);
    onProgress(100, 'Completed');
    return {
      outputFilename: outName,
      outputFiles: [outName],
      sizeBytes: outBuf.length,
      summary: `Merged ${sources.length} images into ${outName}`,
    };
  }

  const srcPath = resolveSafePath(MEDIA_DIR, path.basename(firstSrc));
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Source file "${firstSrc}" was not found in your studio files.`);
  }

  const src = await loadNormalizedSource(srcPath);
  onProgress(40, `Converting ${src.format.toUpperCase()} → ${target.toUpperCase()}...`);

  // 1. Raster image -> raster image or ICO or PDF or DOCX
  if (src.isImage && src.format !== 'svg') {
    if (target === 'pdf' || target === 'docx') {
      const pngBuf = imageBufferToPngBuffer(srcPath, {
        width: options.imageWidth,
        height: options.imageHeight,
        upscaleFactor: options.imageUpscaleFactor,
        enhanceSharpness: options.imageEnhanceSharpness,
      });
      const outName = `${base}_${stamp}.${target}`;
      const outPath = resolveSafePath(MEDIA_DIR, outName);
      const outBuf =
        target === 'pdf'
          ? await buildPdfBuffer({
              title: src.title,
              imagePngBuffers: [pngBuf],
              orientation: options.pdfOrientation,
            })
          : await buildDocxOutputBuffer({
              title: src.title,
              imagePngBuffers: [pngBuf],
            });
      fs.writeFileSync(outPath, outBuf);
      onProgress(100, 'Completed');
      return {
        outputFilename: outName,
        outputFiles: [outName],
        sizeBytes: outBuf.length,
        summary: `Converted ${firstSrc} to ${target.toUpperCase()}`,
      };
    }

    if (target === 'ico') {
      const pngBuf = imageBufferToPngBuffer(srcPath, {
        width: options.imageWidth || 128,
        height: options.imageHeight || 128,
        enhanceSharpness: options.imageEnhanceSharpness,
      });
      const icoBuf = wrapPngAsIco(pngBuf, options.imageWidth || 128, options.imageHeight || 128);
      const outName = `${base}_${stamp}.ico`;
      const outPath = resolveSafePath(MEDIA_DIR, outName);
      fs.writeFileSync(outPath, icoBuf);
      onProgress(100, 'Completed');
      return {
        outputFilename: outName,
        outputFiles: [outName],
        sizeBytes: icoBuf.length,
        summary: `Converted ${firstSrc} to Windows .ico icon`,
      };
    }

    if (IMAGE_EXTS.has(target) && target !== 'svg') {
      const outName = `${base}_${stamp}.${target}`;
      const outPath = resolveSafePath(MEDIA_DIR, outName);
      const inputSize = fs.statSync(srcPath).size;
      const imgResult = runFfmpegImageConvert({
        inputPath: srcPath,
        outputPath: outPath,
        targetFormat: target,
        quality: options.imageQuality,
        width: options.imageWidth,
        height: options.imageHeight,
        upscaleFactor: options.imageUpscaleFactor,
        enhanceSharpness: options.imageEnhanceSharpness,
        compress: options.imageCompress,
        stripMetadata: options.imageStripMetadata,
      });
      const stat = fs.statSync(outPath);
      const hasManualDims = Boolean(options.imageWidth || options.imageHeight);
      const upscaleTag =
        options.imageUpscaleFactor && options.imageUpscaleFactor > 1 && !hasManualDims
          ? `${options.imageUpscaleFactor}× upscaled `
          : '';
      const dimsTag = imgResult.outputDimensions
        ? ` (${imgResult.outputDimensions.width}×${imgResult.outputDimensions.height})`
        : '';
      let sizeDeltaTag = '';
      if (options.imageCompress && inputSize > 0) {
        const pct = Math.round(((inputSize - stat.size) / inputSize) * 100);
        sizeDeltaTag =
          pct > 0
            ? ` · ${formatCompactSize(inputSize)} → ${formatCompactSize(stat.size)} (${pct}% smaller)`
            : ` · ${formatCompactSize(inputSize)} → ${formatCompactSize(stat.size)}`;
      }
      const verb = options.imageCompress
        ? hasManualDims
          ? 'Compressed & resized'
          : 'Compressed'
        : hasManualDims
          ? 'Resized'
          : 'Converted';
      onProgress(100, 'Completed');
      return {
        outputFilename: outName,
        outputFiles: [outName],
        sizeBytes: stat.size,
        summary: `${verb} ${upscaleTag}image to ${target.toUpperCase()}${dimsTag}${sizeDeltaTag}`,
      };
    }

    if (target === 'svg') {
      const pngBuf = imageBufferToPngBuffer(srcPath, {
        width: options.imageWidth,
        height: options.imageHeight,
        upscaleFactor: options.imageUpscaleFactor,
        enhanceSharpness: options.imageEnhanceSharpness,
      });
      const b64 = pngBuf.toString('base64');
      const w = options.imageWidth || 800;
      const h = options.imageHeight || 600;
      const svgText = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n  <image width="${w}" height="${h}" href="data:image/png;base64,${b64}" preserveAspectRatio="xMidYMid meet" />\n</svg>\n`;
      const outName = `${base}_${stamp}.svg`;
      const outPath = resolveSafePath(MEDIA_DIR, outName);
      fs.writeFileSync(outPath, svgText, 'utf8');
      onProgress(100, 'Completed');
      return {
        outputFilename: outName,
        outputFiles: [outName],
        sizeBytes: Buffer.byteLength(svgText, 'utf8'),
        summary: `Wrapped image inside standalone SVG`,
      };
    }

    // Image -> metadata JSON / TXT / HTML description
    const stat = fs.statSync(srcPath);
    const metaPayload = {
      filename: firstSrc,
      format: src.format.toUpperCase(),
      sizeBytes: stat.size,
      note: 'Image asset exported from StudyStream Docs & Images Converter.',
    };
    const content =
      target === 'json'
        ? JSON.stringify(metaPayload, null, 2)
        : target === 'html'
          ? textToHtmlDocument(src.title, JSON.stringify(metaPayload, null, 2))
          : `${src.title}\nFormat: ${src.format.toUpperCase()}\nSize: ${stat.size} bytes\n`;
    const outName = `${base}_${stamp}.${target}`;
    const outPath = resolveSafePath(MEDIA_DIR, outName);
    if (target === 'xlsx') {
      const xlsxBuf = await buildXlsxBuffer([
        {
          name: 'Metadata',
          rows: [
            ['Property', 'Value'],
            ['Filename', firstSrc],
            ['Format', src.format.toUpperCase()],
            ['Size (Bytes)', String(stat.size)],
          ],
        },
      ]);
      fs.writeFileSync(outPath, xlsxBuf);
      onProgress(100, 'Completed');
      return { outputFilename: outName, outputFiles: [outName], sizeBytes: xlsxBuf.length, summary: `Exported image info to XLSX` };
    }
    fs.writeFileSync(outPath, content, 'utf8');
    onProgress(100, 'Completed');
    return {
      outputFilename: outName,
      outputFiles: [outName],
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      summary: `Exported image details to ${target.toUpperCase()}`,
    };
  }

  // 2. Document / Spreadsheet / PDF -> Raster Image(s) or ICO
  if (IMAGE_EXTS.has(target) && target !== 'svg') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studystream_doc2img_'));
    try {
      let pdfInputPath = src.pdfPath;
      if (!pdfInputPath) {
        onProgress(55, 'Rendering pages via PDF layout engine...');
        const isTabularSource = SPREADSHEET_EXTS.has(src.format);
        const pdfBuf = await buildPdfBuffer({
          title: src.title,
          sheets: isTabularSource ? src.sheets : undefined,
          text: isTabularSource ? undefined : src.text || '',
          orientation: options.pdfOrientation,
        });
        pdfInputPath = path.join(tmpDir, 'rendered.pdf');
        fs.writeFileSync(pdfInputPath, pdfBuf);
      }

      const pagePngs = renderPdfPagesToPngsWithGhostscript(pdfInputPath);
      if (pagePngs.length === 0) {
        throw new Error('No pages could be rendered from this document.');
      }

      onProgress(78, `Encoding ${pagePngs.length} page${pagePngs.length > 1 ? 's' : ''} as ${target.toUpperCase()}...`);

      const outFiles: string[] = [];
      let totalBytes = 0;

      for (let i = 0; i < pagePngs.length; i += 1) {
        const pagePngPath = path.join(tmpDir, `raw_page_${i + 1}.png`);
        fs.writeFileSync(pagePngPath, pagePngs[i]);
        const pageName =
          pagePngs.length === 1
            ? `${base}_${stamp}.${target}`
            : `${base}_page_${String(i + 1).padStart(2, '0')}_${stamp}.${target}`;
        const pageOutPath = resolveSafePath(MEDIA_DIR, pageName);

        if (target === 'ico') {
          const resizedPng = imageBufferToPngBuffer(pagePngPath, {
            width: options.imageWidth || 128,
            height: options.imageHeight || 128,
          });
          const icoBuf = wrapPngAsIco(resizedPng, options.imageWidth || 128, options.imageHeight || 128);
          fs.writeFileSync(pageOutPath, icoBuf);
          totalBytes += icoBuf.length;
        } else {
          runFfmpegImageConvert({
            inputPath: pagePngPath,
            outputPath: pageOutPath,
            targetFormat: target,
            quality: options.imageQuality,
            width: options.imageWidth,
            height: options.imageHeight,
            upscaleFactor: options.imageUpscaleFactor,
            enhanceSharpness: options.imageEnhanceSharpness,
          });
          totalBytes += fs.statSync(pageOutPath).size;
        }
        outFiles.push(pageName);
      }

      onProgress(100, 'Completed');
      return {
        outputFilename: outFiles[0],
        outputFiles: outFiles,
        sizeBytes: totalBytes,
        summary: `Rendered ${outFiles.length} page${outFiles.length > 1 ? 's' : ''} to ${target.toUpperCase()}`,
      };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 3. Document / Spreadsheet / PDF -> Spreadsheet / Text / Word / PDF / SVG
  const isTabularSource = SPREADSHEET_EXTS.has(src.format);
  const sheets = src.sheets || [{ name: 'Sheet1', rows: textToRows(src.text || '') }];
  const plainText =
    src.text ||
    sheets
      .map((s) => `[${s.name}]\n` + s.rows.map((r) => r.join('\t')).join('\n'))
      .join('\n\n');

  onProgress(70, `Writing ${target.toUpperCase()} output...`);
  const outName = `${base}_${stamp}.${target}`;
  const outPath = resolveSafePath(MEDIA_DIR, outName);

  let outBuffer: Buffer;

  if (target === 'xlsx') {
    outBuffer = await buildXlsxBuffer(sheets);
  } else if (target === 'csv') {
    outBuffer = Buffer.from(serializeDelimitedText(sheets[0].rows, ','), 'utf8');
  } else if (target === 'tsv') {
    outBuffer = Buffer.from(serializeDelimitedText(sheets[0].rows, '\t'), 'utf8');
  } else if (target === 'json') {
    outBuffer = Buffer.from(JSON.stringify(sheetsToJsonPayload(sheets), null, 2), 'utf8');
  } else if (target === 'md') {
    const mdContent = isTabularSource ? sheetsToMarkdown(sheets) : plainText;
    outBuffer = Buffer.from(mdContent, 'utf8');
  } else if (target === 'txt') {
    const txtContent = isTabularSource
      ? sheets.map((s) => `${s.name}\n${serializeDelimitedText(s.rows, '\t')}`).join('\n\n')
      : plainText;
    outBuffer = Buffer.from(txtContent, 'utf8');
  } else if (target === 'html') {
    const htmlContent = isTabularSource
      ? sheetsToHtmlDocument(src.title, sheets)
      : src.html
        ? `<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(src.title)}</title></head><body>${src.html}</body></html>`
        : textToHtmlDocument(src.title, plainText);
    outBuffer = Buffer.from(htmlContent, 'utf8');
  } else if (target === 'docx') {
    outBuffer = await buildDocxOutputBuffer({
      title: src.title,
      sheets: isTabularSource ? sheets : undefined,
      text: isTabularSource ? undefined : plainText,
    });
  } else if (target === 'pdf') {
    outBuffer = await buildPdfBuffer({
      title: src.title,
      sheets: isTabularSource ? sheets : undefined,
      text: isTabularSource ? undefined : plainText,
      orientation: options.pdfOrientation,
    });
  } else if (target === 'svg') {
    const previewLines = wrapTextLines(plainText, 85).slice(0, 28);
    const tspans = previewLines
      .map((line, i) => `<text x="36" y="${76 + i * 20}" font-family="system-ui, sans-serif" font-size="13" fill="#0f172a">${escapeXml(line)}</text>`)
      .join('\n  ');
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="840" height="${Math.max(240, 120 + previewLines.length * 20)}" viewBox="0 0 840 ${Math.max(240, 120 + previewLines.length * 20)}">\n  <rect width="100%" height="100%" fill="#ffffff"/>\n  <text x="36" y="44" font-family="system-ui, sans-serif" font-size="18" font-weight="700" fill="#1e3a8a">${escapeXml(src.title)}</text>\n  ${tspans}\n</svg>\n`;
    outBuffer = Buffer.from(svg, 'utf8');
  } else {
    throw new Error(`Unsupported target format: .${target}`);
  }

  fs.writeFileSync(outPath, outBuffer);
  onProgress(100, 'Completed');

  // If multiple pages were built or archive requested, helper uses outputFiles
  void buildZipArchive;
  return {
    outputFilename: outName,
    outputFiles: [outName],
    sizeBytes: outBuffer.length,
    summary: `Converted ${firstSrc} (${src.format.toUpperCase()}) → ${target.toUpperCase()}`,
  };
}

/**
 * Seeds clean deterministic sample Excel, Word, PDF, and PNG files on startup
 * so users can test document & image conversions in 1 click immediately.
 */
export async function ensureSampleDocumentAssets(): Promise<void> {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });

  const sampleXlsx = resolveSafePath(MEDIA_DIR, 'sample_study_schedule.xlsx');
  if (!fs.existsSync(sampleXlsx)) {
    const buf = await buildXlsxBuffer([
      {
        name: 'Study Plan',
        rows: [
          ['Week', 'Module', 'Topic', 'Hours', 'Status'],
          ['Week 1', 'Foundations', 'NumPy & Vectorized Arrays', '4.5', 'Completed'],
          ['Week 2', 'Supervised ML', 'Linear & Logistic Regression', '6.0', 'In Progress'],
          ['Week 3', 'Trees', 'Decision Trees & Random Forests', '5.0', 'Planned'],
          ['Week 4', 'Deep Learning', 'Neural Networks & Backprop', '7.5', 'Planned'],
        ],
      },
    ]);
    fs.writeFileSync(sampleXlsx, buf);
  }

  const sampleDocx = resolveSafePath(MEDIA_DIR, 'sample_lecture_notes.docx');
  if (!fs.existsSync(sampleDocx)) {
    const buf = await buildDocxOutputBuffer({
      title: 'Distributed Systems Lecture Summary',
      text: [
        '## Key Invariants',
        'Replication ensures high availability when individual nodes crash or experience network partitions.',
        'Leader election selects a single coordinator per monotonically increasing term.',
        '## Study Checklist',
        '1. Review quorum intersection property.',
        '2. Trace log matching induction proof.',
      ].join('\n\n'),
    });
    fs.writeFileSync(sampleDocx, buf);
  }

  const samplePdf = resolveSafePath(MEDIA_DIR, 'sample_syllabus.pdf');
  if (!fs.existsSync(samplePdf)) {
    const buf = await buildPdfBuffer({
      title: 'StudyStream Course Syllabus',
      text: [
        'Course Code: CS-402 Systems & Machine Learning',
        'Instructor: Dr. Sarah Chen',
        '',
        'Module 1: Data Preparation & Linear Models',
        'Module 2: Cross-Validation, Bias-Variance Tradeoff & Ensemble Methods',
        'Module 3: Production Neural Networks & Evaluation Pipelines',
      ].join('\n'),
    });
    fs.writeFileSync(samplePdf, buf);
  }

  const samplePng = resolveSafePath(MEDIA_DIR, 'sample_diagram.png');
  if (!fs.existsSync(samplePng) && DOC_ENGINE_CAPABILITIES.ffmpeg) {
    await new Promise<void>((resolve) => {
      try {
        const child = spawn(
          FFMPEG_BIN,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'color=c=#1e3a8a:s=640x360:d=0.1',
            '-frames:v',
            '1',
            samplePng,
          ],
          { shell: false, stdio: 'ignore' }
        );
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 15_000);
        child.once('error', () => {
          clearTimeout(timer);
          resolve();
        });
        child.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }
}
