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

      const pageWidth =
        this.extractNumber(pageJson, ['width']) ?? defaultWidth;
      const pageHeight =
        this.extractNumber(pageJson, ['height']) ?? defaultHeight;
      const displayOption = this.extractString(pageJson, ['displayOption']);
      const isHidden = Boolean(pageJson['isHidden'] ?? pageJson['visibility'] === 'HiddenInViewMode');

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
            bindings
              .map((b) => b.entity)
              .filter((t): t is string => Boolean(t)),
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
      this.extractString(reportJson, ['themeCollection.customTheme.name', 'themeName']) ??
      undefined;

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
   * Parses TMDL text files into a semantic model summary.
   *
   * The parser is indentation-aware and distinguishes between:
   *  - structural keywords (`model`, `table`, `column`, `measure`, `relationship`)
   *  - measure properties (`formatString`, `displayFolder`, `description`,
   *    `isHidden`, `lineageTag`, `changedProperty`, `annotation`) which are
   *    detected *before* treating the line as part of a multi-line DAX
   *    expression, so they are no longer swallowed by `measure 'X' = ...`
   *  - expression continuation lines (any other indented text inside an
   *    open `measure` block, including the common `SUM(...)` then `+ 1`
   *    pattern where the first line is on the same line as `measure`).
   */
  parseTmdlFiles(tmdlFiles: InlineTmdlFileDto[]): SemanticModelSummary {
    const tablesMap = new Map<string, TmdlTableSummary>();
    const relationships: TmdlRelationshipSummary[] = [];
    let modelName