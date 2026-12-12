import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import {
  ConvertPbirToLayoutDto,
  InlinePbirPayloadDto,
  InlineTmdlFileDto,
  LayoutBookmarkNode,
  LayoutDiagnostic,
  LayoutPageNode,
  LayoutVisualNode,
  PbirSourceMode,
  ReportLayoutJson,
  SemanticModelSummary,
  TmdlColumnSummary,
  TmdlMeasureSummary,
  TmdlRelationshipSummary,
  TmdlTableSummary,
  ValidatePbirDto,
  VisualBindingSummary,
} from './dto/pbir.dto';

interface LoadedPbirBundle {
  reportDirName?: string;
  definitionPbir?: Record<string, unknown>;
  reportJson?: Record<string, unknown>;
  pagesMetadata?: Record<string, unknown>;
  pages: Array<{
    folderOrKey: string;
    pageJson: Record<string, unknown>;
    visuals: Array<{
      folderOrKey: string;
      visualJson: Record<string, unknown>;
    }>;
  }>;
  bookmarks: Array<{
    folderOrKey: string;
    bookmarkJson: Record<string, unknown>;
  }>;
  tmdlFiles: InlineTmdlFileDto[];
}

/** Subset of ConvertPbirToLayoutDto that loadBundle actually consumes. */
type LoadBundleInput = Pick<
  ConvertPbirToLayoutDto,
  'mode' | 'reportPath' | 'semanticModelPath' | 'inline'
>;

@Injectable()
export class PbirService {
  private readonly logger = new Logger(PbirService.name);

  async convertToReportLayout(dto: ConvertPbirToLayoutDto): Promise<ReportLayoutJson> {
    const bundle = await this.loadBundle(dto);
    const semanticModel = this.parseTmdlFiles(bundle.tmdlFiles);
    const diagnostics: LayoutDiagnostic[] = [];

    const reportJson = bundle.reportJson ?? {};
    const pagesMetadata = bundle.pagesMetadata ?? {};
    const defPbir = bundle.definitionPbir ?? {};

    const defaultWidth =
      this.extractNumber(reportJson, ['width', 'canvasWidth', 'layoutSettings.width']) ?? 1280;
    const defaultHeight =
      this.extractNumber(reportJson, ['height', 'canvasHeight', 'layoutSettings.height']) ?? 720;

    const activePageName =
      this.extractString(pagesMetadata, ['activePageName']) ??
      this.extractString(reportJson, ['activePageName']);

    const explicitOrder = Array.isArray(pagesMetadata.pageOrder)
      ? (pagesMetadata.pageOrder.filter((x): x is string => typeof x === 'string'))
      : [];

    const pages: LayoutPageNode[] = bundle.pages.map((rawPage, idx) => {
      const pageJson = rawPage.pageJson ?? {};
      const pageId =
        this.extractString(pageJson, ['name', 'id']) ?? rawPage.folderOrKey;
      const displayName =
        this.extractString(pageJson, ['displayName', 'title']) ?? pageId;

      const orderIdx = explicitOrder.indexOf(pageId);
      const ordinal =
        orderIdx >= 0
          ? orderIdx
          : this.extractNumber(pageJson, ['ordinal']) ?? idx;

      const pageWidth = this.extractNumber(pageJson, ['width']) ?? defaultWidth;
      const pageHeight = this.extractNumber(pageJson, ['height']) ?? defaultHeight;
      const displayOption = this.extractString(pageJson, ['displayOption']);
      const isHidden = Boolean(
        pageJson['isHidden'] ?? pageJson['visibility'] === 'HiddenInViewMode',
      );

      const visuals: LayoutVisualNode[] = rawPage.visuals.map((rawVisual, vIdx) => {
        const visualJson = rawVisual.visualJson ?? {};
        const visualId =
          this.extractString(visualJson, ['name', 'id']) ?? rawVisual.folderOrKey;

        const visualContainer = this.asRecord(visualJson['visual']) ?? visualJson;
        const visualType =
          this.extractString(visualContainer, ['visualType', 'type']) ??
          this.extractString(visualJson, ['visualType']) ??
          'unknown';

        const visualName =
          this.extractString(visualJson, ['visualName', 'title']) ??
          this.extractString(visualContainer, ['visualName']) ??
          `${visualType}_${visualId}`;

        const posObj =
          this.asRecord(visualJson['position']) ??
          this.asRecord(visualJson['layout']) ??
          {};

        const position = {
          x: this.toNum(posObj['x'], 0),
          y: this.toNum(posObj['y'], 0),
          z: this.toNum(posObj['z'], vIdx),
          width: this.toNum(posObj['width'], 200),
          height: this.toNum(posObj['height'], 150),
        };

        const bindings = this.extractVisualBindings(visualJson, semanticModel);
        const referencedTables = Array.from(
          new Set(
            bindings.map((b) => b.entity).filter((t): t is string => Boolean(t)),
          ),
        );
        const referencedMeasures = Array.from(
          new Set(
            bindings
              .filter((b) => b.fieldType === 'measure' && b.property)
              .map((b) => `${b.entity ? `${b.entity}.` : ''}${b.property}`),
          ),
        );

        const visualHidden = Boolean(
          visualJson['isHidden'] ?? visualContainer['isHidden'] ?? false,
        );
        const altText =
          this.extractString(visualContainer, ['altText', 'accessibility.altText']) ??
          this.extractString(visualJson, ['altText']);

        if (dto.includeDiagnostics !== false) {
          for (const binding of bindings) {
            if (!binding.resolvedInModel && binding.entity) {
              diagnostics.push({
                severity: 'warning',
                code: 'UNRESOLVED_MODEL_BINDING',
                message: `Visual "${visualName}" references "${binding.entity}${
                  binding.property ? `.${binding.property}` : ''
                }" which was not found in parsed TMDL.`,
                pageName: displayName,
                visualId,
              });
            }
          }
        }

        return {
          id: visualId,
          name: visualName,
          visualType,
          position,
          bindings,
          referencedTables,
          referencedMeasures,
          isHidden: visualHidden,
          altText,
        };
      });

      if (dto.includeDiagnostics !== false) {
        this.detectOverlaps(visuals, displayName, diagnostics);
      }

      return {
        id: pageId,
        name: pageId,
        displayName,
        ordinal,
        width: pageWidth,
        height: pageHeight,
        displayOption,
        isHidden,
        visuals,
      };
    });

    pages.sort((a, b) => a.ordinal - b.ordinal);

    const bookmarks: LayoutBookmarkNode[] = bundle.bookmarks.map((b) => {
      const bJson = b.bookmarkJson ?? {};
      const id = this.extractString(bJson, ['name', 'id']) ?? b.folderOrKey;
      const displayName = this.extractString(bJson, ['displayName', 'name']) ?? id;
      const targetPage = this.extractString(bJson, [
        'explorationState.activeSection',
        'activePageName',
      ]);
      return {
        id,
        name: id,
        displayName,
        activePageName: targetPage,
      };
    });

    const governanceIndex = this.buildGovernanceIndex(pages, semanticModel);

    const reportId =
      dto.reportId ??
      this.extractString(defPbir, ['id', 'reportId']) ??
      this.extractString(reportJson, ['id', 'name']) ??
      bundle.reportDirName ??
      'pbir-report';

    const reportName =
      dto.reportName ??
      this.extractString(reportJson, ['displayName', 'name']) ??
      bundle.reportDirName ??
      reportId;

    const themeName =
      this.extractString(reportJson, [
        'themeCollection.customTheme.name',
        'themeName',
      ]) ?? undefined;

    const result: ReportLayoutJson = {
      schemaVersion: '1.0.0',
      generatedAt: new Date().toISOString(),
      converter: {
        engine: 'powerbi-llm-pbir-tmdl-converter',
        pbirSchemas: {
          page: 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.1.0/schema.json',
          visualContainer:
            'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.11.0/schema.json',
          pagesMetadata:
            'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.1.0/schema.json',
          bookmark:
            'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/bookmark/2.1.0/schema.json',
        },
      },
      report: {
        id: reportId,
        name: reportName,
        activePageName,
        pageOrder: pages.map((p) => p.name),
        themeName,
        defaultCanvas: {
          width: defaultWidth,
          height: defaultHeight,
        },
      },
      pages,
      bookmarks,
      semanticModel: dto.includeSemanticDetails !== false ? semanticModel : undefined,
      governanceIndex,
      diagnostics: dto.includeDiagnostics !== false ? diagnostics : undefined,
    };

    return result;
  }

  async validatePbirSource(dto: ValidatePbirDto): Promise<{
    valid: boolean;
    mode: PbirSourceMode;
    pageCount: number;
    visualCount: number;
    tmdlFileCount: number;
    issues: LayoutDiagnostic[];
  }> {
    const issues: LayoutDiagnostic[] = [];
    let bundle: LoadedPbirBundle | null = null;

    try {
      bundle = await this.loadBundle({
        mode: dto.mode,
        reportPath: dto.reportPath,
        semanticModelPath: dto.semanticModelPath,
        inline: dto.inline,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      issues.push({
        severity: 'error',
        code: 'SOURCE_LOAD_FAILED',
        message,
      });
      return {
        valid: false,
        mode: dto.mode,
        pageCount: 0,
        visualCount: 0,
        tmdlFileCount: 0,
        issues,
      };
    }

    if (!bundle.reportJson && bundle.pages.length === 0) {
      issues.push({
        severity: 'warning',
        code: 'MISSING_REPORT_AND_PAGES',
        message: 'No report.json or pages found in PBIR bundle.',
      });
    }

    if (bundle.tmdlFiles.length === 0) {
      issues.push({
        severity: 'warning',
        code: 'NO_TMDL_FILES',
        message: 'No TMDL files found; semantic model bindings will rely on PBIR hints only.',
      });
    }

    const visualCount = bundle.pages.reduce((acc, p) => acc + p.visuals.length, 0);
    const hasErrors = issues.some((i) => i.severity === 'error');

    return {
      valid: !hasErrors,
      mode: dto.mode,
      pageCount: bundle.pages.length,
      visualCount,
      tmdlFileCount: bundle.tmdlFiles.length,
      issues,
    };
  }

  /**
   * Parses TMDL files into a semantic model summary.
   *
   * Key behavior:
   *  - The parser is indentation-aware. Structural keywords (`table`, `column`,
   *    `measure`, `relationship`) start new objects regardless of the previous
   *    object's state.
   *  - Property lines (`formatString:`, `displayFolder:`, `description:`,
   *    `isHidden:`, `lineageTag:`, `changedProperty`, `annotation`) are
   *    detected *before* being considered part of a multi-line DAX expression,
   *    so they are attached to the object that owns them instead of being
   *    swallowed by `measure 'X' = SUM(...)`.
   *  - Any other indented line inside an active measure is treated as DAX
   *    continuation and appended to the expression with relative indentation
   *    preserved.
   */
  parseTmdlFiles(tmdlFiles: InlineTmdlFileDto[]): SemanticModelSummary {
    const tablesMap = new Map<string, TmdlTableSummary>();
    const relationships: TmdlRelationshipSummary[] = [];
    let modelName: string | undefined;
    let culture: string | undefined;

    for (const file of tmdlFiles) {
      const lines = file.content.replace(/\r\n/g, '\n').split('\n');
      let currentTable: TmdlTableSummary | null = null;
      let currentColumn: TmdlColumnSummary | null = null;
      let currentMeasure: TmdlMeasureSummary | null = null;
      let currentRel: TmdlRelationshipSummary | null = null;
      let pendingDocComment: string | undefined;
      let measureBaseIndent = 0;

      const flushMeasure = () => {
        if (currentTable && currentMeasure) {
          currentMeasure.expression = currentMeasure.expression.trim();
          currentTable.measures.push(currentMeasure);
          currentMeasure = null;
        }
      };

      const flushColumn = () => {
        flushMeasure();
        if (currentTable && currentColumn) {
          currentTable.columns.push(currentColumn);
          currentColumn = null;
        }
      };

      const flushRelationship = () => {
        if (currentRel && currentRel.fromTable && currentRel.toTable) {
          relationships.push(currentRel);
          currentRel = null;
        }
      };

      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const trimmed = rawLine.trim();
        const indent = rawLine.length - rawLine.trimStart().length;

        if (!trimmed) continue;

        if (trimmed.startsWith('///')) {
          const docText = trimmed.replace(/^\/\/\/\s?/, '').trim();
          pendingDocComment = pendingDocComment
            ? `${pendingDocComment} ${docText}`
            : docText;
          continue;
        }

        // --- model (indent 0) ---
        const modelMatch = trimmed.match(/^model\s+(.+)$/i);
        if (modelMatch && indent === 0) {
          flushColumn();
          flushRelationship();
          modelName = this.unquoteTmdlName(modelMatch[1]);
          pendingDocComment = undefined;
          continue;
        }

        // --- culture (any indent) ---
        const cultureMatch = trimmed.match(/^culture\s*[:=]\s*(.+)$/i);
        if (cultureMatch) {
          culture = this.unquoteTmdlName(cultureMatch[1]);
          continue;
        }

        // --- table (indent <= 1) ---
        const tableMatch = trimmed.match(/^table\s+(.+)$/i);
        if (tableMatch && indent <= 1) {
          flushColumn();
          flushRelationship();
          const tName = this.unquoteTmdlName(tableMatch[1]);
          currentTable = tablesMap.get(tName) ?? {
            name: tName,
            isHidden: false,
            description: pendingDocComment,
            columns: [],
            measures: [],
          };
          if (pendingDocComment && !currentTable.description) {
            currentTable.description = pendingDocComment;
          }
          tablesMap.set(tName, currentTable);
          pendingDocComment = undefined;
          continue;
        }

        // --- relationship (indent <= 1) ---
        const relMatch = trimmed.match(/^relationship\s*(.*)$/i);
        if (relMatch && indent <= 1) {
          flushColumn();
          flushRelationship();
          const relName = relMatch[1] ? this.unquoteTmdlName(relMatch[1]) : undefined;
          currentRel = {
            name: relName,
            fromTable: '',
            fromColumn: '',
            toTable: '',
            toColumn: '',
            isActive: true,
          };
          pendingDocComment = undefined;
          continue;
        }

        if (currentRel && indent > 0) {
          const fromMatch = trimmed.match(/^fromColumn\s*[:=]\s*(.+)$/i);
          if (fromMatch) {
            const parsed = this.parseQualifiedColumn(fromMatch[1]);
            currentRel.fromTable = parsed.table;
            currentRel.fromColumn = parsed.column;
            continue;
          }
          const toMatch = trimmed.match(/^toColumn\s*[:=]\s*(.+)$/i);
          if (toMatch) {
            const parsed = this.parseQualifiedColumn(toMatch[1]);
            currentRel.toTable = parsed.table;
            currentRel.toColumn = parsed.column;
            continue;
          }
          const crossMatch = trimmed.match(
            /^crossFilteringBehavior\s*[:=]\s*(.+)$/i,
          );
          if (crossMatch) {
            currentRel.crossFilteringBehavior = this.unquoteTmdlName(crossMatch[1]);
            continue;
          }
          const isActiveMatch = trimmed.match(/^isActive\s*[:=]\s*(true|false)$/i);
          if (isActiveMatch) {
            currentRel.isActive = isActiveMatch[1].toLowerCase() === 'true';
            continue;
          }
        }

        if (currentTable) {
          // --- new column ---
          const columnMatch = trimmed.match(/^column\s+(.+)$/i);
          if (columnMatch) {
            flushColumn();
            const cName = this.unquoteTmdlName(columnMatch[1]);
            currentColumn = {
              name: cName,
              description: pendingDocComment,
              isHidden: false,
            };
            pendingDocComment = undefined;
            continue;
          }

          // --- new measure (inline `= expr` form) ---
          const measureMatch = trimmed.match(/^measure\s+(.+?)\s*=\s*(.*)$/i);
          if (measureMatch) {
            flushColumn();
            const mName = this.unquoteTmdlName(measureMatch[1]);
            const inlineExpr = measureMatch[2] ?? '';
            currentMeasure = {
              name: mName,
              expression: inlineExpr,
              description: pendingDocComment,
              isHidden: false,
            };
            pendingDocComment = undefined;
            measureBaseIndent = indent;
            continue;
          }

          // --- column properties ---
          if (currentColumn) {
            const dataTypeMatch = trimmed.match(/^dataType\s*[:=]\s*(.+)$/i);
            if (dataTypeMatch) {
              currentColumn.dataType = this.unquoteTmdlName(dataTypeMatch[1]);
              continue;
            }
            const sourceColumnMatch = trimmed.match(/^sourceColumn\s*[:=]\s*(.+)$/i);
            if (sourceColumnMatch) {
              currentColumn.sourceColumn = this.unquoteTmdlName(sourceColumnMatch[1]);
              continue;
            }
            const summarizeMatch = trimmed.match(/^summarizeBy\s*[:=]\s*(.+)$/i);
            if (summarizeMatch) {
              currentColumn.summarizeBy = this.unquoteTmdlName(summarizeMatch[1]);
              continue;
            }
            const formatMatch = trimmed.match(/^formatString\s*[:=]\s*(.+)$/i);
            if (formatMatch) {
              currentColumn.formatString = this.unquoteTmdlName(formatMatch[1]);
              continue;
            }
            const folderMatch = trimmed.match(/^displayFolder\s*[:=]\s*(.+)$/i);
            if (folderMatch) {
              currentColumn.displayFolder = this.unquoteTmdlName(folderMatch[1]);
              continue;
            }
            const descMatch = trimmed.match(/^description\s*[:=]\s*(.+)$/i);
            if (descMatch) {
              currentColumn.description = this.unquoteTmdlName(descMatch[1]);
              continue;
            }
          }

          // --- measure properties ---
          if (currentMeasure) {
            const formatMatch = trimmed.match(/^formatString\s*[:=]\s*(.+)$/i);
            if (formatMatch) {
              currentMeasure.formatString = this.unquoteTmdlName(formatMatch[1]);
              continue;
            }
            const folderMatch = trimmed.match(/^displayFolder\s*[:=]\s*(.+)$/i);
            if (folderMatch) {
              currentMeasure.displayFolder = this.unquoteTmdlName(folderMatch[1]);
              continue;
            }
            const descMatch = trimmed.match(/^description\s*[:=]\s*(.+)$/i);
            if (descMatch) {
              currentMeasure.description = this.unquoteTmdlName(descMatch[1]);
              continue;
            }
            if (/^lineageTag\s*[:=]/i.test(trimmed)) continue;
            if (/^changedProperty\b/i.test(trimmed)) continue;
            if (/^annotation\b/i.test(trimmed)) continue;
            if (/^kpi\b/i.test(trimmed)) continue;
          }

          // --- isHidden (all levels) ---
          if (trimmed === 'isHidden') {
            if (currentMeasure) currentMeasure.isHidden = true;
            else if (currentColumn) currentColumn.isHidden = true;
            else currentTable.isHidden = true;
            continue;
          }
          const isHiddenMatch = trimmed.match(
            /^isHidden\s*[:=]\s*(true|false)$/i,
          );
          if (isHiddenMatch) {
            const val = isHiddenMatch[1].toLowerCase() === 'true';
            if (currentMeasure) currentMeasure.isHidden = val;
            else if (currentColumn) currentColumn.isHidden = val;
            else currentTable.isHidden = val;
            continue;
          }

          // --- expression continuation ---
          if (currentMeasure) {
            const sliceAt = Math.min(indent, measureBaseIndent);
            const content = rawLine.slice(sliceAt);
            currentMeasure.expression += `\n${content}`;
            continue;
          }
        }
      }

      flushColumn();
      flushRelationship();
    }

    const tables = Array.from(tablesMap.values());
    const totalColumns = tables.reduce((sum, t) => sum + t.columns.length, 0);
    const totalMeasures = tables.reduce((sum, t) => sum + t.measures.length, 0);

    return {
      modelName,
      culture,
      tables,
      relationships,
      totalTables: tables.length,
      totalColumns,
      totalMeasures,
      totalRelationships: relationships.length,
    };
  }

  private async loadBundle(dto: LoadBundleInput): Promise<LoadedPbirBundle> {
    if (dto.mode === PbirSourceMode.INLINE) {
      return this.loadInlineBundle(dto.inline);
    }

    if (!dto.reportPath) {
      throw new BadRequestException(
        'reportPath is required when mode is "filesystem".',
      );
    }

    const resolvedReportDir = await this.resolveReportDirectory(dto.reportPath);
    const reportDirName = path.basename(resolvedReportDir);

    const defPath = path.join(resolvedReportDir, 'definition.pbir');
    const definitionPbir = await this.tryReadJson(defPath);

    const defSubdir = path.join(resolvedReportDir, 'definition');
    const hasDefSubdir = await this.exists(defSubdir);
    const baseJsonDir = hasDefSubdir ? defSubdir : resolvedReportDir;

    const reportJson =
      (await this.tryReadJson(path.join(baseJsonDir, 'report.json'))) ??
      (await this.tryReadJson(path.join(resolvedReportDir, 'report.json')));

    const pagesMetadata = await this.tryReadJson(
      path.join(baseJsonDir, 'pages', 'pages.json'),
    );

    const pages: LoadedPbirBundle['pages'] = [];
    const pagesDir = path.join(baseJsonDir, 'pages');
    if (await this.exists(pagesDir)) {
      const entries = await fs.readdir(pagesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const pageFolder = path.join(pagesDir, entry.name);
        const pageJson =
          (await this.tryReadJson(path.join(pageFolder, 'page.json'))) ?? {};

        const visuals: LoadedPbirBundle['pages'][number]['visuals'] = [];
        const visualsDir = path.join(pageFolder, 'visuals');
        if (await this.exists(visualsDir)) {
          const visualEntries = await fs.readdir(visualsDir, {
            withFileTypes: true,
          });
          for (const vEntry of visualEntries) {
            if (!vEntry.isDirectory()) continue;
            const visualJson = await this.tryReadJson(
              path.join(visualsDir, vEntry.name, 'visual.json'),
            );
            if (visualJson) {
              visuals.push({
                folderOrKey: vEntry.name,
                visualJson,
              });
            }
          }
        }

        pages.push({
          folderOrKey: entry.name,
          pageJson,
          visuals,
        });
      }
    }

    const bookmarks: LoadedPbirBundle['bookmarks'] = [];
    const bookmarksDir = path.join(baseJsonDir, 'bookmarks');
    if (await this.exists(bookmarksDir)) {
      const bEntries = await fs.readdir(bookmarksDir, { withFileTypes: true });
      for (const bEntry of bEntries) {
        if (bEntry.isDirectory()) {
          const bJson = await this.tryReadJson(
            path.join(bookmarksDir, bEntry.name, 'bookmark.json'),
          );
          if (bJson) bookmarks.push({ folderOrKey: bEntry.name, bookmarkJson: bJson });
        } else if (
          bEntry.name.endsWith('.bookmark.json') ||
          bEntry.name.endsWith('.json')
        ) {
          const bJson = await this.tryReadJson(path.join(bookmarksDir, bEntry.name));
          if (bJson) bookmarks.push({ folderOrKey: bEntry.name, bookmarkJson: bJson });
        }
      }
    }

    const tmdlFiles = await this.loadTmdlFromFilesystem(
      resolvedReportDir,
      definitionPbir,
      dto.semanticModelPath,
    );

    return {
      reportDirName,
      definitionPbir: definitionPbir ?? undefined,
      reportJson: reportJson ?? undefined,
      pagesMetadata: pagesMetadata ?? undefined,
      pages,
      bookmarks,
      tmdlFiles,
    };
  }

  private loadInlineBundle(inline?: InlinePbirPayloadDto): LoadedPbirBundle {
    if (!inline) {
      throw new BadRequestException(
        'inline payload is required when mode is "inline".',
      );
    }

    const pages: LoadedPbirBundle['pages'] = [];
    if (inline.pages) {
      for (const [pageKey, pageData] of Object.entries(inline.pages)) {
        const visuals: LoadedPbirBundle['pages'][number]['visuals'] = [];
        if (pageData.visuals) {
          for (const [visKey, visJson] of Object.entries(pageData.visuals)) {
            visuals.push({
              folderOrKey: visKey,
              visualJson: visJson ?? {},
            });
          }
        }
        pages.push({
          folderOrKey: pageKey,
          pageJson: pageData.pageJson ?? {},
          visuals,
        });
      }
    }

    const bookmarks: LoadedPbirBundle['bookmarks'] = [];
    if (inline.bookmarks) {
      for (const [bKey, bJson] of Object.entries(inline.bookmarks)) {
        bookmarks.push({
          folderOrKey: bKey,
          bookmarkJson: bJson ?? {},
        });
      }
    }

    return {
      definitionPbir: inline.definitionPbir,
      reportJson: inline.reportJson,
      pagesMetadata: inline.pagesMetadata,
      pages,
      bookmarks,
      tmdlFiles: inline.tmdlFiles ?? [],
    };
  }

  private async resolveReportDirectory(inputPath: string): Promise<string> {
    const absPath = path.resolve(inputPath);
    if (!(await this.exists(absPath))) {
      throw new NotFoundException(`PBIR path not found: ${absPath}`);
    }

    if (absPath.endsWith('.Report')) {
      return absPath;
    }

    // If a PBIP root folder was passed, look for a *.Report directory inside it.
    const entries = await fs.readdir(absPath, { withFileTypes: true });
    const reportDir = entries.find(
      (e) => e.isDirectory() && e.name.endsWith('.Report'),
    );
    if (reportDir) {
      return path.join(absPath, reportDir.name);
    }

    // No *.Report subdirectory — accept the path only if it looks like a report folder.
    const hasDefinitionPbir = await this.exists(path.join(absPath, 'definition.pbir'));
    const hasDefinitionSubdir = await this.exists(path.join(absPath, 'definition'));
    const hasReportJson = await this.exists(path.join(absPath, 'report.json'));
    if (hasDefinitionPbir || hasDefinitionSubdir || hasReportJson) {
      return absPath;
    }

    throw new NotFoundException(
      `No *.Report directory found under ${absPath} and the folder does not look like a report directory ` +
        `(missing definition.pbir, definition/, and report.json).`,
    );
  }

  private async loadTmdlFromFilesystem(
    reportDir: string,
    definitionPbir: Record<string, unknown> | null,
    explicitModelPath?: string,
  ): Promise<InlineTmdlFileDto[]> {
    const candidatePaths: string[] = [];

    if (explicitModelPath) {
      candidatePaths.push(path.resolve(explicitModelPath));
    }

    const datasetRef = this.extractString(definitionPbir ?? {}, [
      'datasetReference.byPath.path',
      'semanticModel.byPath.path',
    ]);

    if (datasetRef) {
      candidatePaths.push(path.resolve(reportDir, datasetRef));
    }

    const parentDir = path.dirname(reportDir);
    if (await this.exists(parentDir)) {
      const siblings = await fs.readdir(parentDir, { withFileTypes: true });
      for (const s of siblings) {
        if (s.isDirectory() && s.name.endsWith('.SemanticModel')) {
          candidatePaths.push(path.join(parentDir, s.name));
        }
      }
    }

    const collected: InlineTmdlFileDto[] = [];
    for (const candidate of candidatePaths) {
      if (!(await this.exists(candidate))) continue;
      const stat = await fs.stat(candidate);
      if (stat.isFile() && candidate.endsWith('.tmdl')) {
        const content = await fs.readFile(candidate, 'utf8');
        collected.push({ fileName: path.basename(candidate), content });
      } else if (stat.isDirectory()) {
        await this.collectTmdlRecursive(candidate, candidate, collected);
      }
      if (collected.length > 0) break;
    }

    return collected;
  }

  private async collectTmdlRecursive(
    rootDir: string,
    currentDir: string,
    out: InlineTmdlFileDto[],
  ): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await this.collectTmdlRecursive(rootDir, fullPath, out);
      } else if (entry.isFile() && entry.name.endsWith('.tmdl')) {
        const content = await fs.readFile(fullPath, 'utf8');
        out.push({
          fileName: path.relative(rootDir, fullPath),
          content,
        });
      }
    }
  }

  private extractVisualBindings(
    visualJson: Record<string, unknown>,
    semanticModel: SemanticModelSummary,
  ): VisualBindingSummary[] {
    const bindings: VisualBindingSummary[] = [];
    const seen = new Set<string>();

    const walk = (node: unknown, roleHint?: string) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, roleHint);
        return;
      }

      const rec = node as Record<string, unknown>;

      const measureObj = this.asRecord(rec['Measure']);
      if (measureObj) {
        const entity = this.extractEntityName(measureObj);
        const property = this.extractString(measureObj, [
          'Property',
          'property',
          'Name',
        ]);
        if (property) {
          this.pushBinding(bindings, seen, semanticModel, {
            role: roleHint ?? 'values',
            entity,
            property,
            fieldType: 'measure',
          });
        }
      }

      const columnObj = this.asRecord(rec['Column']);
      if (columnObj) {
        const entity = this.extractEntityName(columnObj);
        const property = this.extractString(columnObj, [
          'Property',
          'property',
          'Name',
        ]);
        if (property) {
          this.pushBinding(bindings, seen, semanticModel, {
            role: roleHint ?? 'category',
            entity,
            property,
            fieldType: 'column',
          });
        }
      }

      const aggObj = this.asRecord(rec['Aggregation']);
      if (aggObj) {
        const innerExpr = this.asRecord(aggObj['Expression']);
        const innerCol = this.asRecord(innerExpr?.['Column']);
        const entity = this.extractEntityName(innerCol ?? aggObj);
        const property =
          this.extractString(innerCol ?? {}, ['Property', 'property']) ??
          this.extractString(aggObj, ['Property', 'property']);
        if (property) {
          this.pushBinding(bindings, seen, semanticModel, {
            role: roleHint ?? 'values',
            entity,
            property,
            fieldType: 'aggregation',
          });
        }
      }

      for (const [k, v] of Object.entries(rec)) {
        if (k === 'Measure' || k === 'Column' || k === 'Aggregation') continue;
        const nextRole =
          k === 'Values' ||
          k === 'Y' ||
          k === 'Rows' ||
          k === 'Columns' ||
          k === 'Category' ||
          k === 'X'
            ? k.toLowerCase()
            : roleHint;
        walk(v, nextRole);
      }
    };

    // Walk both the top-level `query` and the nested `visual.query`, if present.
    const hasQuery = Boolean(visualJson['query']);
    const hasVisual = Boolean(visualJson['visual']);
    if (hasQuery) walk(visualJson['query']);
    if (hasVisual) walk(visualJson['visual']);
    if (!hasQuery && !hasVisual) walk(visualJson);

    return bindings;
  }

  private pushBinding(
    out: VisualBindingSummary[],
    seen: Set<string>,
    semanticModel: SemanticModelSummary,
    candidate: Omit<VisualBindingSummary, 'resolvedInModel'>,
  ): void {
    const key = `${candidate.role}|${candidate.entity ?? ''}|${
      candidate.property ?? ''
    }|${candidate.fieldType}`;
    if (seen.has(key)) return;
    seen.add(key);

    const resolvedInModel = this.isFieldInModel(
      semanticModel,
      candidate.entity,
      candidate.property,
      candidate.fieldType,
    );

    out.push({
      ...candidate,
      resolvedInModel,
    });
  }

  private isFieldInModel(
    model: SemanticModelSummary,
    entity: string | undefined,
    property: string | undefined,
    fieldType: VisualBindingSummary['fieldType'],
  ): boolean {
    if (!property) return false;
    const targetTables = entity
      ? model.tables.filter((t) => t.name.toLowerCase() === entity.toLowerCase())
      : model.tables;

    for (const tbl of targetTables) {
      if (fieldType === 'measure') {
        if (
          tbl.measures.some((m) => m.name.toLowerCase() === property.toLowerCase())
        ) {
          return true;
        }
      } else {
        if (
          tbl.columns.some((c) => c.name.toLowerCase() === property.toLowerCase())
        ) {
          return true;
        }
        if (
          tbl.measures.some((m) => m.name.toLowerCase() === property.toLowerCase())
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private detectOverlaps(
    visuals: LayoutVisualNode[],
    pageName: string,
    diagnostics: LayoutDiagnostic[],
  ): void {
    const visible = visuals.filter((v) => !v.isHidden);
    for (let i = 0; i < visible.length; i++) {
      for (let j = i + 1; j < visible.length; j++) {
        const a = visible[i].position;
        const b = visible[j].position;
        const overlapX = Math.max(
          0,
          Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
        );
        const overlapY = Math.max(
          0,
          Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
        );
        if (overlapX > 2 && overlapY > 2) {
          diagnostics.push({
            severity: 'warning',
            code: 'VISUAL_OVERLAP_DETECTED',
            message: `Visuals "${visible[i].name}" and "${visible[j].name}" overlap on page "${pageName}".`,
            pageName,
            visualId: visible[j].id,
          });
        }
      }
    }
  }

  private buildGovernanceIndex(
    pages: LayoutPageNode[],
    semanticModel: SemanticModelSummary,
  ): ReportLayoutJson['governanceIndex'] {
    const tablePages = new Map<string, Set<string>>();
    const tableVisuals = new Map<string, number>();

    const measurePages = new Map<string, Set<string>>();
    const measureVisuals = new Map<string, number>();
    const usedMeasureNames = new Set<string>();
    const usedMeasureQualified = new Set<string>();

    for (const page of pages) {
      for (const visual of page.visuals) {
        for (const t of visual.referencedTables) {
          if (!tablePages.has(t)) tablePages.set(t, new Set());
          tablePages.get(t)!.add(page.name);
          tableVisuals.set(t, (tableVisuals.get(t) ?? 0) + 1);
        }

        for (const b of visual.bindings) {
          if (b.fieldType === 'measure' && b.property) {
            const fullKey = `${b.entity ? `${b.entity}.` : ''}${b.property}`;
            if (!measurePages.has(fullKey)) measurePages.set(fullKey, new Set());
            measurePages.get(fullKey)!.add(page.name);
            measureVisuals.set(fullKey, (measureVisuals.get(fullKey) ?? 0) + 1);
            usedMeasureNames.add(b.property.toLowerCase());
            if (b.entity) {
              usedMeasureQualified.add(
                `${b.entity.toLowerCase()}.${b.property.toLowerCase()}`,
              );
            }
          }
        }
      }
    }

    const tableUsage: ReportLayoutJson['governanceIndex']['tableUsage'] = {};
    for (const [tbl, pSet] of tablePages.entries()) {
      tableUsage[tbl] = {
        pageCount: pSet.size,
        visualCount: tableVisuals.get(tbl) ?? 0,
        pages: Array.from(pSet),
      };
    }

    const measureUsage: ReportLayoutJson['governanceIndex']['measureUsage'] = {};
    for (const [mKey, pSet] of measurePages.entries()) {
      measureUsage[mKey] = {
        pageCount: pSet.size,
        visualCount: measureVisuals.get(mKey) ?? 0,
        pages: Array.from(pSet),
      };
    }

    const unreferencedMeasures: string[] = [];
    for (const tbl of semanticModel.tables) {
      for (const m of tbl.measures) {
        const qualified = `${tbl.name.toLowerCase()}.${m.name.toLowerCase()}`;
        if (usedMeasureQualified.has(qualified)) continue;
        if (usedMeasureNames.has(m.name.toLowerCase())) continue;
        unreferencedMeasures.push(`${tbl.name}.${m.name}`);
      }
    }

    return {
      tableUsage,
      measureUsage,
      unreferencedMeasures,
    };
  }

  private extractEntityName(obj: Record<string, unknown>): string | undefined {
    const fromExpr = this.asRecord(obj['Expression']);
    const fromSourceRef = this.asRecord(fromExpr?.['SourceRef']);
    const directSourceRef = this.asRecord(obj['SourceRef']);
    return (
      this.extractString(fromSourceRef ?? {}, ['Entity', 'entity']) ??
      this.extractString(directSourceRef ?? {}, ['Entity', 'entity']) ??
      this.extractString(obj, ['Entity', 'entity', 'Table', 'table'])
    );
  }

  private parseQualifiedColumn(raw: string): { table: string; column: string } {
    const cleaned = raw.trim();

    // 'Table'.'Column' / "Table"."Column" / Table.Column
    const dotMatch = cleaned.match(/^'?([^'.]+)'?\.'?([^']+)'?$/);
    if (dotMatch) {
      return {
        table: this.unquoteTmdlName(dotMatch[1]),
        column: this.unquoteTmdlName(dotMatch[2]),
      };
    }

    // Table[Column] / 'Table'[Column]
    const bracketMatch = cleaned.match(/^'?([^'\[]+)'?\[([^\]]+)\]$/);
    if (bracketMatch) {
      return {
        table: this.unquoteTmdlName(bracketMatch[1]),
        column: this.unquoteTmdlName(bracketMatch[2]),
      };
    }

    return { table: '', column: this.unquoteTmdlName(cleaned) };
  }

  private unquoteTmdlName(raw: string): string {
    const s = raw.trim();
    if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
      return s.slice(1, -1);
    }
    return s;
  }

  private asRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  }

  private extractString(
    obj: Record<string, unknown>,
    paths: string[],
  ): string | undefined {
    for (const p of paths) {
      const val = this.getByPath(obj, p);
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
    return undefined;
  }

  private extractNumber(
    obj: Record<string, unknown>,
    paths: string[],
  ): number | undefined {
    for (const p of paths) {
      const val = this.getByPath(obj, p);
      if (typeof val === 'number' && Number.isFinite(val)) {
        return val;
      }
    }
    return undefined;
  }

  private getByPath(obj: Record<string, unknown>, dotPath: string): unknown {
    const parts = dotPath.split('.');
    let current: unknown = obj;
    for (const part of parts) {
      if (!current || typeof current !== 'object') return undefined;
      current = (current as Record<string, unknown>)[part];
    }
    return current;
  }

  private toNum(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  private async exists(targetPath: string): Promise<boolean> {
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  private async tryReadJson(
    filePath: string,
  ): Promise<Record<string, unknown> | null> {
    if (!(await this.exists(filePath))) return null;
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw) as Record<string, unknown>;
    } catch (err) {
      this.logger.warn(`Failed to parse JSON at ${filePath}: ${String(err)}`);
      return null;
    }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */