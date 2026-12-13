import { BadRequestException } from '@nestjs/common';

export interface ParsedTmdlMeasure {
  name: string;
  expression: string;
  description?: string;
  businessDefinition?: string;
  synonyms: string[];
  formatString?: string;
  displayFolder?: string;
  lineageTag?: string;
  unit?: string;
  family?: string;
  timeBasis?: string;
  comparison?: string;
  priority?: string;
  requiresSelection?: string;
  enrichmentStatus?: string;
  annotations: Record<string, string>;
}

export interface ParsedTmdlTable {
  tableName: string;
  measures: ParsedTmdlMeasure[];
}

function unquoteTmdlValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  return trimmed;
}

function cleanDaxExpression(lines: string[]): string {
  const withoutFences = lines.filter((line) => line.trim() !== '```');
  while (withoutFences.length > 0 && withoutFences[0].trim() === '') {
    withoutFences.shift();
  }
  while (withoutFences.length > 0 && withoutFences[withoutFences.length - 1].trim() === '') {
    withoutFences.pop();
  }

  const nonEmpty = withoutFences.filter((line) => line.trim().length > 0);
  if (nonEmpty.length === 0) {
    return '';
  }

  const minIndent = Math.min(
    ...nonEmpty.map((line) => {
      const match = line.match(/^(\s*)/);
      return match ? match[1].length : 0;
    }),
  );

  return withoutFences
    .map((line) => (line.trim().length === 0 ? '' : line.slice(minIndent).replace(/\s+$/, '')))
    .join('\n')
    .trim();
}

function parseSynonyms(raw?: string): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ).slice(0, 50);
}

function getIndentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === '\t') {
      width += 4;
    } else if (ch === ' ') {
      width += 1;
    } else {
      break;
    }
  }
  return width;
}

export function parseMeasureTmdl(rawContent: string, expectedTable = '_measure'): ParsedTmdlTable {
  if (!rawContent || !rawContent.trim()) {
    throw new BadRequestException('TMDL content is empty');
  }

  const normalized = rawContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let tableName = expectedTable;
  let tableIndent = -1;
  let measureIndent = -1;
  let currentMeasure: {
    name: string;
    expressionLines: string[];
    collectingExpression: boolean;
    formatString?: string;
    displayFolder?: string;
    lineageTag?: string;
    annotations: Record<string, string>;
  } | null = null;

  const measures: ParsedTmdlMeasure[] = [];

  const finalizeMeasure = () => {
    if (!currentMeasure) return;
    const expression = cleanDaxExpression(currentMeasure.expressionLines);
    if (!currentMeasure.name || !expression) {
      throw new BadRequestException(
        `Invalid measure block in TMDL: "${currentMeasure.name || '<unnamed>'}" is missing a DAX expression`,
      );
    }

    const ann = currentMeasure.annotations;
    const description = ann.Description || undefined;
    const synonyms = parseSynonyms(ann.Synonyms);

    measures.push({
      name: currentMeasure.name,
      expression,
      description,
      businessDefinition: description,
      synonyms,
      formatString: currentMeasure.formatString,
      displayFolder: currentMeasure.displayFolder,
      lineageTag: currentMeasure.lineageTag,
      unit: ann.Unit || undefined,
      family: ann.Family || undefined,
      timeBasis: ann.TimeBasis || undefined,
      comparison: ann.Comparison || undefined,
      priority: ann.Priority || undefined,
      requiresSelection: ann.RequiresSelection || undefined,
      enrichmentStatus: ann.EnrichmentStatus || undefined,
      annotations: ann,
    });

    currentMeasure = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const indent = getIndentWidth(line);

    const tableMatch = line.match(/^\s*table\s+(.+?)\s*$/);
    if (tableMatch && indent <= (tableIndent === -1 ? indent : tableIndent)) {
      finalizeMeasure();
      tableName = unquoteTmdlValue(tableMatch[1]);
      tableIndent = indent;
      measureIndent = -1;
      continue;
    }

    const measureStartMatch = line.match(/^\s*measure\s+(.+?)\s*=\s*(.*)$/);
    if (measureStartMatch) {
      finalizeMeasure();
      measureIndent = indent;
      const measureName = unquoteTmdlValue(measureStartMatch[1]);
      const inlineExpr = measureStartMatch[2] ?? '';
      const expressionLines: string[] = [];
      let collectingExpression = true;

      if (inlineExpr.trim().length > 0) {
        expressionLines.push(inlineExpr);
        if (inlineExpr.trim() !== '```') {
          collectingExpression = false;
        }
      }

      currentMeasure = {
        name: measureName,
        expressionLines,
        collectingExpression,
        annotations: {},
      };
      continue;
    }

    if (!currentMeasure) {
      continue;
    }

    const isChildPropertyLine =
      indent > measureIndent &&
      /^(formatString|displayFolder|lineageTag|changedProperty|annotation)\b/.test(trimmed);

    if (currentMeasure.collectingExpression) {
      if (trimmed === '```') {
        currentMeasure.collectingExpression = false;
        continue;
      }
      if (isChildPropertyLine && currentMeasure.expressionLines.some((l) => l.trim().length > 0)) {
        currentMeasure.collectingExpression = false;
      } else {
        currentMeasure.expressionLines.push(line);
        continue;
      }
    }

    if (indent <= measureIndent && trimmed.length > 0) {
      finalizeMeasure();
      continue;
    }

    if (trimmed.length === 0 || trimmed.startsWith('changedProperty')) {
      continue;
    }

    const formatMatch = trimmed.match(/^formatString\s*:\s*(.+)$/);
    if (formatMatch) {
      currentMeasure.formatString = unquoteTmdlValue(formatMatch[1]);
      continue;
    }

    const folderMatch = trimmed.match(/^displayFolder\s*:\s*(.+)$/);
    if (folderMatch) {
      currentMeasure.displayFolder = unquoteTmdlValue(folderMatch[1]);
      continue;
    }

    const lineageMatch = trimmed.match(/^lineageTag\s*:\s*(.+)$/);
    if (lineageMatch) {
      currentMeasure.lineageTag = unquoteTmdlValue(lineageMatch[1]);
      continue;
    }

    const annotationMatch = trimmed.match(/^annotation\s+([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (annotationMatch) {
      const key = annotationMatch[1].trim();
      const val = unquoteTmdlValue(annotationMatch[2]);
      currentMeasure.annotations[key] = val;
    }
  }

  finalizeMeasure();

  if (measures.length === 0) {
    throw new BadRequestException('No valid measures were found in the provided TMDL content');
  }

  return { tableName, measures };
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */