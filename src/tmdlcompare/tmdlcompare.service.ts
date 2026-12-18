import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { createHash } from 'node:crypto';
import {
  CompareTmdlDto,
  GlossaryAlignmentItem,
  GlossaryTermInputDto,
  ParsedTmdlObject,
  TmdlCompareResponse,
  TmdlFileComparison,
  TmdlObjectImprovement,
  TmdlObjectKind,
} from './dto/tmdlcompare.dto';

/**
 * Bump this version when the shape of `TmdlCompareResponse` changes (e.g., a
 * new field is added). The version is embedded in the cache key — bumping it
 * immediately invalidates every cached response instead of waiting for TTL.
 */
const COMPARE_CACHE_VERSION = 'v1';

type LineDiffOp =
  | { type: 'context'; line: string }
  | { type: 'add'; line: string }
  | { type: 'remove'; line: string };

@Injectable()
export class TmdlCompareService {
  private readonly logger = new Logger(TmdlCompareService.name);
  private readonly cacheTtlMs: number;

  constructor(
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
  ) {
    // Env: TMDLCOMPARE_CACHE_TTL_MS (default 300000 = 5 min). 0 disables.
    this.cacheTtlMs = this.resolveCacheTtl();
  }

  /* ---------------------------------------------------------------------- */
  /* Cache helpers                                                          */
  /* ---------------------------------------------------------------------- */

  private resolveCacheTtl(): number {
    const raw = this.config.get<string>('TMDLCOMPARE_CACHE_TTL_MS');
    if (!raw) return 5 * 60 * 1000;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 5 * 60 * 1000;
    return parsed;
  }

  /**
   * Deterministic cache key from the full comparison input.
   *
   * The `organizationId` and `semanticModelId` are included because they
   * appear verbatim in the response — if we excluded them, a comparison
   * computed for org A could be served to org B with the wrong orgId
   * echoed back.
   *
   * `JSON.stringify` on the full DTO is simple and correct for typical
   * payloads (1–5 MB). For very large inputs (hundreds of MB), consider
   * switching to a streaming hash — see the docblock above the service
   * class for the trade-off.
   */
  private computeCacheKey(dto: CompareTmdlDto): string {
    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          organizationId: dto.organizationId ?? null,
          semanticModelId: dto.semanticModelId ?? null,
          originalFiles: dto.originalFiles,
          enrichedFiles: dto.enrichedFiles,
          glossaryTerms: dto.glossaryTerms ?? [],
          includeUnchanged: dto.includeUnchanged ?? false,
        }),
      )
      .digest('hex')
      .slice(0, 32);
    return `tmdlcompare:compare:${COMPARE_CACHE_VERSION}:${hash}`;
  }

  /* ---------------------------------------------------------------------- */
  /* Public entry point                                                     */
  /* ---------------------------------------------------------------------- */

  async compare(dto: CompareTmdlDto): Promise<TmdlCompareResponse> {
    // Validate input BEFORE the cache lookup — invalid requests must not
    // be cached (otherwise a rejected input could be served as a "successful"
    // cached response on retry).
    if (!dto.originalFiles?.length && !dto.enrichedFiles?.length) {
      throw new BadRequestException(
        'At least one original or enriched TMDL file must be provided.',
      );
    }

    const cacheKey = this.computeCacheKey(dto);

    // ---- Cache-aside read ----
    if (this.cacheTtlMs > 0) {
      try {
        const cached = await this.cache.get<TmdlCompareResponse>(cacheKey);
        if (cached) {
          this.logger.debug(`Cache HIT ${cacheKey}`);
          // Deep-clone so callers can never mutate the cached value.
          // structuredClone is faster than JSON roundtrip for large responses
          // and TmdlCompareResponse is a plain JSON-compatible object.
          const cloned = structuredClone(cached);
          // Override comparedAt with a fresh timestamp — the response should
          // reflect when the user performed this comparison, not when the
          // cache was populated.
          cloned.comparedAt = new Date().toISOString();
          return cloned;
        }
      } catch (err) {
        this.logger.warn(`Cache read failed for ${cacheKey}: ${String(err)}`);
      }
      this.logger.debug(`Cache MISS ${cacheKey} — computing comparison`);
    }

    // ---- Compute from input ----
    const response = this.computeCompareResponse(dto);

    // ---- Cache write ----
    if (this.cacheTtlMs > 0) {
      try {
        await this.cache.set(cacheKey, response, this.cacheTtlMs);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${cacheKey}: ${String(err)}`);
      }
    }

    return response;
  }

  /* ---------------------------------------------------------------------- */
  /* Public invalidation hook (optional)                                    */
  /* ---------------------------------------------------------------------- */

  /**
   * Invalidates a cached comparison for a specific input. Useful for targeted
   * invalidation — e.g., if a downstream processor changes the compare
   * algorithm in a backward-compatible way and you want fresh results without
   * bumping `COMPARE_CACHE_VERSION` (which would invalidate everything).
   */
  async invalidateCompareCache(dto: CompareTmdlDto): Promise<void> {
    const cacheKey = this.computeCacheKey(dto);
    try {
      await this.cache.del(cacheKey);
      this.logger.debug(`Invalidated cache ${cacheKey}`);
    } catch (err) {
      this.logger.warn(
        `Cache invalidation failed for ${cacheKey}: ${String(err)}`,
      );
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Computation (unchanged from original)                                  */
  /* ---------------------------------------------------------------------- */

  private computeCompareResponse(dto: CompareTmdlDto): TmdlCompareResponse {
    const glossary = dto.glossaryTerms ?? [];
    const includeUnchanged = dto.includeUnchanged ?? false;

    const originalByNormName = new Map(
      dto.originalFiles.map((f) => [this.normalizeFileKey(f.fileName), f]),
    );
    const enrichedByNormName = new Map(
      dto.enrichedFiles.map((f) => [this.normalizeFileKey(f.fileName), f]),
    );

    const allKeys = Array.from(
      new Set([...originalByNormName.keys(), ...enrichedByNormName.keys()]),
    );

    const files: TmdlFileComparison[] = allKeys.map((key) => {
      const orig = originalByNormName.get(key) ?? null;
      const enr = enrichedByNormName.get(key) ?? null;
      return this.compareSingleFile(
        orig?.fileName ?? enr!.fileName,
        orig?.fileName ?? null,
        orig?.content ?? '',
        enr?.content ?? '',
        glossary,
        includeUnchanged,
      );
    });

    const totals = files.reduce(
      (acc, f) => {
        acc.filesCompared += 1;
        acc.objectsEvaluated += f.summary.totalObjects;
        acc.objectsAdded += f.summary.addedObjects;
        acc.objectsImproved += f.summary.improvedObjects;
        acc.objectsRemoved += f.summary.removedObjects;
        acc.objectsUnchanged += f.summary.unchangedObjects;
        acc.descriptionsAddedOrImproved +=
          f.summary.objectsWithNewDescription +
          f.summary.objectsWithExpandedDescription;
        acc.glossaryTermsNewlyCovered += f.summary.glossaryTermsNewlyCovered;
        return acc;
      },
      {
        filesCompared: 0,
        objectsEvaluated: 0,
        objectsAdded: 0,
        objectsImproved: 0,
        objectsRemoved: 0,
        objectsUnchanged: 0,
        descriptionsAddedOrImproved: 0,
        glossaryTermsEvaluated: glossary.length,
        glossaryTermsMatched: 0,
        glossaryTermsNewlyCovered: 0,
      },
    );

    const glossarySummary = this.aggregateGlossarySummary(files, glossary);
    totals.glossaryTermsMatched = glossarySummary.filter(
      (g) => g.presentInEnriched || g.presentInOriginal,
    ).length;

    const overallHighlights = this.buildOverallHighlights(
      totals,
      glossarySummary,
    );

    return {
      comparedAt: new Date().toISOString(),
      organizationId: dto.organizationId ?? null,
      semanticModelId: dto.semanticModelId ?? null,
      totals,
      overallHighlights,
      glossarySummary,
      files,
    };
  }

  private compareSingleFile(
    displayFileName: string,
    matchedOriginalFileName: string | null,
    originalContent: string,
    enrichedContent: string,
    glossary: GlossaryTermInputDto[],
    includeUnchanged: boolean,
  ): TmdlFileComparison {
    const status: TmdlFileComparison['status'] =
      matchedOriginalFileName && enrichedContent
        ? 'compared'
        : enrichedContent
          ? 'added'
          : 'removed';

    const origObjects = this.parseTmdlObjects(originalContent, displayFileName);
    const enrObjects = this.parseTmdlObjects(enrichedContent, displayFileName);

    const origMap = new Map(origObjects.map((o) => [o.key, o]));
    const enrMap = new Map(enrObjects.map((o) => [o.key, o]));
    const objectKeys = Array.from(
      new Set([...origMap.keys(), ...enrMap.keys()]),
    );

    const allObjectImprovements: TmdlObjectImprovement[] = objectKeys.map((k) =>
      this.compareObject(origMap.get(k) ?? null, enrMap.get(k) ?? null, glossary),
    );

    const addedObjects = allObjectImprovements.filter(
      (o) => o.status === 'added',
    ).length;
    const improvedObjects = allObjectImprovements.filter(
      (o) => o.status === 'improved',
    ).length;
    const removedObjects = allObjectImprovements.filter(
      (o) => o.status === 'removed',
    ).length;
    const unchangedObjects = allObjectImprovements.filter(
      (o) => o.status === 'unchanged',
    ).length;

    const objectsWithNewDescription = allObjectImprovements.filter(
      (o) => !o.originalDescription && Boolean(o.enrichedDescription),
    ).length;
    const objectsWithExpandedDescription = allObjectImprovements.filter(
      (o) =>
        Boolean(o.originalDescription) &&
        Boolean(o.enrichedDescription) &&
        o.descriptionImproved,
    ).length;

    const glossaryAlignments = this.evaluateGlossaryForTexts(
      glossary,
      originalContent,
      enrichedContent,
    );

    const visibleObjects = includeUnchanged
      ? allObjectImprovements
      : allObjectImprovements.filter((o) => o.status !== 'unchanged');

    const improvementsSummary = this.buildFileImprovementsSummary(
      displayFileName,
      {
        addedObjects,
        improvedObjects,
        removedObjects,
        unchangedObjects,
        objectsWithNewDescription,
        objectsWithExpandedDescription,
      },
      glossaryAlignments,
    );

    const unifiedDiff = this.buildUnifiedDiff(
      matchedOriginalFileName ?? `/dev/null`,
      displayFileName,
      originalContent,
      enrichedContent,
    );

    return {
      fileName: displayFileName,
      matchedOriginalFileName,
      status,
      summary: {
        totalObjects: allObjectImprovements.length,
        addedObjects,
        improvedObjects,
        removedObjects,
        unchangedObjects,
        objectsWithNewDescription,
        objectsWithExpandedDescription,
        glossaryTermsMatched: glossaryAlignments.filter(
          (g) => g.presentInEnriched || g.presentInOriginal,
        ).length,
        glossaryTermsNewlyCovered: glossaryAlignments.filter(
          (g) => g.newlyCoveredByEnrichment,
        ).length,
      },
      objects: visibleObjects,
      glossaryAlignments,
      unifiedDiff,
      improvementsSummary,
    };
  }

  private compareObject(
    orig: ParsedTmdlObject | null,
    enr: ParsedTmdlObject | null,
    glossary: GlossaryTermInputDto[],
  ): TmdlObjectImprovement {
    const ref = enr ?? orig!;
    const origDesc = orig?.description?.trim() || null;
    const enrDesc = enr?.description?.trim() || null;

    const descriptionImproved =
      (!origDesc && Boolean(enrDesc)) ||
      (Boolean(origDesc) &&
        Boolean(enrDesc) &&
        origDesc !== enrDesc &&
        (enrDesc!.length >= origDesc!.length ||
          this.tokenize(enrDesc!).length >= this.tokenize(origDesc!).length));

    const expressionChanged =
      (orig?.expression?.trim() ?? null) !== (enr?.expression?.trim() ?? null);

    const addedAnnotations: Record<string, string> = {};
    const updatedAnnotations: Record<string, string> = {};
    for (const [k, v] of Object.entries(enr?.annotations ?? {})) {
      if (!(k in (orig?.annotations ?? {}))) {
        addedAnnotations[k] = v;
      } else if (orig!.annotations[k] !== v) {
        updatedAnnotations[k] = v;
      }
    }

    const addedProperties: Record<string, string> = {};
    const updatedProperties: Record<string, string> = {};
    for (const [k, v] of Object.entries(enr?.properties ?? {})) {
      if (!(k in (orig?.properties ?? {}))) {
        addedProperties[k] = v;
      } else if (orig!.properties[k] !== v) {
        updatedProperties[k] = v;
      }
    }

    const combinedEnrichedText = [
      enr?.name ?? '',
      enr?.description ?? '',
      enr?.expression ?? '',
      Object.entries(enr?.annotations ?? {})
        .map(([k, v]) => `${k} ${v}`)
        .join(' '),
    ].join(' ');

    const matchedGlossaryTerms = glossary
      .filter((term) => this.matchesGlossaryTerm(term, combinedEnrichedText))
      .map((term) => term.term);

    let status: TmdlObjectImprovement['status'] = 'unchanged';
    if (!orig && enr) {
      status = 'added';
    } else if (orig && !enr) {
      status = 'removed';
    } else if (
      descriptionImproved ||
      expressionChanged ||
      Object.keys(addedAnnotations).length > 0 ||
      Object.keys(updatedAnnotations).length > 0 ||
      Object.keys(addedProperties).length > 0 ||
      Object.keys(updatedProperties).length > 0 ||
      origDesc !== enrDesc
    ) {
      status = 'improved';
    }

    const highlights: string[] = [];
    if (status === 'added') {
      highlights.push(`Added ${ref.kind} "${ref.name}".`);
    } else if (status === 'removed') {
      highlights.push(`Removed ${ref.kind} "${ref.name}".`);
    }

    if (!origDesc && enrDesc) {
      highlights.push(
        `Added business/technical description: "${this.truncate(enrDesc, 140)}".`,
      );
    } else if (origDesc && enrDesc && origDesc !== enrDesc) {
      highlights.push(
        `Refined description (${origDesc.length} -> ${enrDesc.length} chars).`,
      );
    }

    if (expressionChanged && enr?.expression) {
      highlights.push('Updated DAX/expression definition.');
    }

    const addedAnnKeys = Object.keys(addedAnnotations);
    if (addedAnnKeys.length > 0) {
      highlights.push(`Added annotations: ${addedAnnKeys.join(', ')}.`);
    }

    const updatedAnnKeys = Object.keys(updatedAnnotations);
    if (updatedAnnKeys.length > 0) {
      highlights.push(`Updated annotations: ${updatedAnnKeys.join(', ')}.`);
    }

    if (matchedGlossaryTerms.length > 0) {
      highlights.push(
        `Aligned with glossary terms: ${matchedGlossaryTerms.join(', ')}.`,
      );
    }

    return {
      key: ref.key,
      kind: ref.kind,
      name: ref.name,
      ...(ref.parentTable ? { parentTable: ref.parentTable } : {}),
      status,
      originalDescription: origDesc,
      enrichedDescription: enrDesc,
      descriptionImproved,
      expressionChanged,
      addedAnnotations,
      updatedAnnotations,
      addedProperties,
      updatedProperties,
      matchedGlossaryTerms,
      highlights,
    };
  }

  private splitMeasureHeader(rawHeaderRest: string): {
    name: string;
    initialExpression: string | null;
  } {
    let inSingleQuote = false;
    let inDoubleQuote = false;

    for (let i = 0; i < rawHeaderRest.length; i += 1) {
      const ch = rawHeaderRest[i];
      if (ch === "'" && !inDoubleQuote) {
        if (rawHeaderRest[i + 1] === "'") {
          i += 1;
        } else {
          inSingleQuote = !inSingleQuote;
        }
      } else if (ch === '"' && !inSingleQuote) {
        if (rawHeaderRest[i + 1] === '"') {
          i += 1;
        } else {
          inDoubleQuote = !inDoubleQuote;
        }
      } else if (ch === '=' && !inSingleQuote && !inDoubleQuote) {
        const namePart = rawHeaderRest.slice(0, i).trim();
        const exprPart = rawHeaderRest.slice(i + 1).trim();
        return {
          name: this.unquoteIdentifier(namePart),
          initialExpression: exprPart || null,
        };
      }
    }

    return {
      name: this.unquoteIdentifier(rawHeaderRest.trim()),
      initialExpression: null,
    };
  }

  private parseTmdlObjects(
    content: string,
    fileName: string,
  ): ParsedTmdlObject[] {
    if (!content.trim()) return [];

    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const results: ParsedTmdlObject[] = [];

    let currentTable: string | undefined;
    let pendingDocComments: string[] = [];
    let current: {
      kind: TmdlObjectKind;
      name: string;
      parentTable?: string;
      indent: number;
      startLine: number;
      description: string | null;
      expressionLines: string[];
      inExpression: boolean;
      annotations: Record<string, string>;
      properties: Record<string, string>;
    } | null = null;

    const finalizeCurrent = (endLineIndex: number) => {
      if (!current) return;
      const rawBlock = lines.slice(current.startLine, endLineIndex).join('\n');
      const exprText = current.expressionLines.join('\n').trim() || null;
      const key = current.parentTable
        ? `${current.kind}:${this.normalizeIdentifier(current.parentTable)}.${this.normalizeIdentifier(current.name)}`
        : `${current.kind}:${this.normalizeIdentifier(current.name)}`;

      results.push({
        key,
        kind: current.kind,
        name: current.name,
        ...(current.parentTable ? { parentTable: current.parentTable } : {}),
        fileName,
        description: current.description?.trim() || null,
        expression: exprText,
        annotations: current.annotations,
        properties: current.properties,
        rawBlock,
      });
      current = null;
    };

    const headerMatchRegex =
      /^(table|column|measure|hierarchy|partition|relationship|role|model)\s+(.+)$/i;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      const indent = line.length - line.trimStart().length;

      if (trimmed.startsWith('///')) {
        pendingDocComments.push(trimmed.replace(/^\/\/\/\s?/, ''));
        continue;
      }

      if (!trimmed) {
        if (current && current.inExpression) {
          current.expressionLines.push('');
        }
        continue;
      }

      const headerMatch = trimmed.match(headerMatchRegex);
      if (headerMatch) {
        const rawKind = headerMatch[1].toLowerCase();
        const kind = this.mapKind(rawKind);

        if (kind === 'table') {
          finalizeCurrent(i);
          const rawName = this.unquoteIdentifier(headerMatch[2].trim());
          currentTable = rawName;
          current = {
            kind: 'table',
            name: rawName,
            indent,
            startLine: i,
            description:
              pendingDocComments.length > 0
                ? pendingDocComments.join(' ').trim()
                : null,
            expressionLines: [],
            inExpression: false,
            annotations: {},
            properties: {},
          };
          pendingDocComments = [];
          continue;
        }

        if (kind !== 'model') {
          finalizeCurrent(i);
          const parentTable =
            kind === 'column' ||
            kind === 'measure' ||
            kind === 'hierarchy' ||
            kind === 'partition'
              ? currentTable
              : undefined;

          let objName: string;
          const initialExprLines: string[] = [];
          let startedInExpression = false;

          if (kind === 'measure') {
            const parsedMeasure = this.splitMeasureHeader(headerMatch[2]);
            objName = parsedMeasure.name;
            if (parsedMeasure.initialExpression) {
              initialExprLines.push(parsedMeasure.initialExpression);
              startedInExpression = true;
            }
          } else {
            objName = this.unquoteIdentifier(headerMatch[2].trim());
          }

          current = {
            kind,
            name: objName,
            ...(parentTable ? { parentTable } : {}),
            indent,
            startLine: i,
            description:
              pendingDocComments.length > 0
                ? pendingDocComments.join(' ').trim()
                : null,
            expressionLines: initialExprLines,
            inExpression: startedInExpression,
            annotations: {},
            properties: {},
          };
          pendingDocComments = [];
          continue;
        }
      }

      if (current) {
        if (indent <= current.indent && !trimmed.startsWith('annotation')) {
          finalizeCurrent(i);
          i -= 1;
          continue;
        }

        const descMatch = trimmed.match(/^description\s*[:=]\s*(.+)$/i);
        if (descMatch) {
          current.inExpression = false;
          const parsedDesc = this.unquoteString(descMatch[1].trim());
          current.description = current.description
            ? `${current.description} ${parsedDesc}`.trim()
            : parsedDesc;
          continue;
        }

        const annotationMatch = trimmed.match(
          /^annotation\s+([^=\s]+)\s*=\s*(.+)$/i,
        );
        if (annotationMatch) {
          current.inExpression = false;
          current.annotations[this.unquoteIdentifier(annotationMatch[1])] =
            this.unquoteString(annotationMatch[2].trim());
          continue;
        }

        const exprInlineMatch = trimmed.match(
          /^(?:expression|source)\s*=\s*(.+)$/i,
        );
        if (exprInlineMatch) {
          current.inExpression = true;
          current.expressionLines = [exprInlineMatch[1].trim()];
          continue;
        }

        if (/^(?:expression|source)\s*$/i.test(trimmed)) {
          current.inExpression = true;
          current.expressionLines = [];
          continue;
        }

        const propMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*[:=]\s*(.+)$/);
        if (propMatch && !current.inExpression) {
          current.properties[propMatch[1]] = this.unquoteString(
            propMatch[2].trim(),
          );
          continue;
        }

        if (current.inExpression) {
          current.expressionLines.push(trimmed);
        }
      } else {
        pendingDocComments = [];
      }
    }

    finalizeCurrent(lines.length);
    return results;
  }

  private evaluateGlossaryForTexts(
    glossary: GlossaryTermInputDto[],
    originalText: string,
    enrichedText: string,
  ): GlossaryAlignmentItem[] {
    return glossary.map((item) => {
      const matchedOrig = this.findMatchingLabels(item, originalText);
      const matchedEnr = this.findMatchingLabels(item, enrichedText);
      const presentInOriginal = matchedOrig.length > 0;
      const presentInEnriched = matchedEnr.length > 0;

      return {
        termId: item.id ?? null,
        term: item.term,
        matchedAliases: Array.from(new Set([...matchedOrig, ...matchedEnr])),
        presentInOriginal,
        presentInEnriched,
        newlyCoveredByEnrichment: !presentInOriginal && presentInEnriched,
        definitionSnippet: this.truncate(item.definition.trim(), 180),
      };
    });
  }

  private matchesGlossaryTerm(
    item: GlossaryTermInputDto,
    text: string,
  ): boolean {
    return this.findMatchingLabels(item, text).length > 0;
  }

  private findMatchingLabels(
    item: GlossaryTermInputDto,
    text: string,
  ): string[] {
    if (!text.trim()) return [];
    const normalizedHaystack = this.normalizeSearchText(text);
    const candidates = [item.term, ...(item.synonyms ?? [])]
      .map((s) => s?.trim())
      .filter((s): s is string => Boolean(s));

    const hits: string[] = [];
    for (const candidate of candidates) {
      const needle = this.normalizeSearchText(candidate);
      if (!needle) continue;
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
      if (regex.test(normalizedHaystack)) {
        hits.push(candidate);
      }
    }
    return hits;
  }

  private aggregateGlossarySummary(
    files: TmdlFileComparison[],
    glossary: GlossaryTermInputDto[],
  ): GlossaryAlignmentItem[] {
    return glossary.map((term) => {
      const items = files
        .map((f) =>
          f.glossaryAlignments.find(
            (g) =>
              (g.termId && term.id && g.termId === term.id) ||
              g.term.toLowerCase() === term.term.toLowerCase(),
          ),
        )
        .filter((g): g is GlossaryAlignmentItem => Boolean(g));

      const presentInOriginal = items.some((g) => g.presentInOriginal);
      const presentInEnriched = items.some((g) => g.presentInEnriched);
      const matchedAliases = Array.from(
        new Set(items.flatMap((g) => g.matchedAliases)),
      );

      return {
        termId: term.id ?? null,
        term: term.term,
        matchedAliases,
        presentInOriginal,
        presentInEnriched,
        newlyCoveredByEnrichment: !presentInOriginal && presentInEnriched,
        definitionSnippet: this.truncate(term.definition.trim(), 180),
      };
    });
  }

  private buildFileImprovementsSummary(
    fileName: string,
    stats: {
      addedObjects: number;
      improvedObjects: number;
      removedObjects: number;
      unchangedObjects: number;
      objectsWithNewDescription: number;
      objectsWithExpandedDescription: number;
    },
    glossaryAlignments: GlossaryAlignmentItem[],
  ): string[] {
    const lines: string[] = [];
    if (stats.objectsWithNewDescription > 0) {
      lines.push(
        `${fileName}: added descriptions to ${stats.objectsWithNewDescription} object(s).`,
      );
    }
    if (stats.objectsWithExpandedDescription > 0) {
      lines.push(
        `${fileName}: refined descriptions on ${stats.objectsWithExpandedDescription} object(s).`,
      );
    }
    if (stats.addedObjects > 0) {
      lines.push(`${fileName}: introduced ${stats.addedObjects} new object(s).`);
    }
    const newlyCovered = glossaryAlignments.filter(
      (g) => g.newlyCoveredByEnrichment,
    );
    if (newlyCovered.length > 0) {
      lines.push(
        `${fileName}: introduced glossary alignment for ${newlyCovered.map((g) => g.term).join(', ')}.`,
      );
    }
    if (lines.length === 0) {
      lines.push(`${fileName}: no structural or metadata improvements detected.`);
    }
    return lines;
  }

  private buildOverallHighlights(
    totals: TmdlCompareResponse['totals'],
    glossarySummary: GlossaryAlignmentItem[],
  ): string[] {
    const highlights: string[] = [
      `Compared ${totals.filesCompared} TMDL file(s) covering ${totals.objectsEvaluated} semantic model object(s).`,
      `${totals.objectsImproved} object(s) improved and ${totals.objectsAdded} new object(s) added.`,
      `${totals.descriptionsAddedOrImproved} object description(s) added or enriched.`,
    ];

    if (totals.glossaryTermsEvaluated > 0) {
      const newlyCovered = glossarySummary
        .filter((g) => g.newlyCoveredByEnrichment)
        .map((g) => g.term);
      highlights.push(
        `Matched ${totals.glossaryTermsMatched}/${totals.glossaryTermsEvaluated} glossary term(s); ${newlyCovered.length} newly covered by enrichment${newlyCovered.length ? ` (${newlyCovered.join(', ')})` : ''}.`,
      );
    }

    return highlights;
  }

  private buildUnifiedDiff(
    fromLabel: string,
    toLabel: string,
    originalText: string,
    enrichedText: string,
  ): string {
    const a = originalText.replace(/\r\n/g, '\n').split('\n');
    const b = enrichedText.replace(/\r\n/g, '\n').split('\n');
    const ops = this.computeLineDiff(a, b);

    const hasChanges = ops.some((op) => op.type !== 'context');
    if (!hasChanges) {
      return `--- ${fromLabel}\n+++ ${toLabel}\n@@ No differences @@`;
    }

    const diffLines: string[] = [`--- ${fromLabel}`, `+++ ${toLabel}`];
    for (const op of ops) {
      if (op.type === 'add') diffLines.push(`+ ${op.line}`);
      else if (op.type === 'remove') diffLines.push(`- ${op.line}`);
      else diffLines.push(`  ${op.line}`);
    }
    return diffLines.join('\n');
  }

  private computeLineDiff(a: string[], b: string[]): LineDiffOp[] {
    const m = a.length;
    const n = b.length;

    if (m * n > 250_000) {
      const fallback: LineDiffOp[] = [];
      for (const line of a) fallback.push({ type: 'remove', line });
      for (const line of b) fallback.push({ type: 'add', line });
      return fallback;
    }

    const dp: number[][] = Array.from({ length: m + 1 }, () =>
      Array<number>(n + 1).fill(0),
    );

    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (a[i] === b[j]) {
          dp[i][j] = 1 + dp[i + 1][j + 1];
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    const ops: LineDiffOp[] = [];
    let i = 0;
    let j = 0;

    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ type: 'context', line: a[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'remove', line: a[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', line: b[j] });
        j += 1;
      }
    }

    while (i < m) {
      ops.push({ type: 'remove', line: a[i] });
      i += 1;
    }

    while (j < n) {
      ops.push({ type: 'add', line: b[j] });
      j += 1;
    }

    return ops;
  }

  private mapKind(raw: string): TmdlObjectKind {
    switch (raw.toLowerCase()) {
      case 'model':
        return 'model';
      case 'table':
        return 'table';
      case 'column':
        return 'column';
      case 'measure':
        return 'measure';
      case 'hierarchy':
        return 'hierarchy';
      case 'partition':
        return 'partition';
      case 'relationship':
        return 'relationship';
      case 'role':
        return 'role';
      default:
        return 'other';
    }
  }

  private normalizeFileKey(fileName: string): string {
    return fileName.trim().replace(/\\/g, '/').toLowerCase();
  }

  private normalizeIdentifier(value: string): string {
    return this.unquoteIdentifier(value).trim().toLowerCase();
  }

  private unquoteIdentifier(value: string): string {
    const trimmed = value.trim();
    if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
    return this.unquoteString(trimmed);
  }

  private unquoteString(value: string): string {
    const trimmed = value.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
      return trimmed.slice(1, -1).replace(/""/g, '"');
    }
    return trimmed;
  }

  private normalizeSearchText(value: string): string {
    return value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private tokenize(value: string): string[] {
    return this.normalizeSearchText(value).split(/\s+/).filter(Boolean);
  }

  private truncate(value: string, maxLen: number): string {
    if (value.length <= maxLen) return value;
    return `${value.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
