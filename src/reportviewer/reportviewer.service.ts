import { BadRequestException, Injectable } from '@nestjs/common';
import {
  RenderReportLayoutDto,
  RenderedPageView,
  RenderedReportLayoutResponse,
  RenderedVisualItem,
  ReportBookmarkDefinitionDto,
  ReportPageDefinitionDto,
} from './dto/reportviewer.dto';

@Injectable()
export class ReportViewerService {
  renderLayout(dto: RenderReportLayoutDto): RenderedReportLayoutResponse {
    const layout = dto.layout;
    if (!layout?.pages || layout.pages.length === 0) {
      throw new BadRequestException(
        'Report layout must contain at least one page.',
      );
    }

    const orderedPages = this.orderPages(
      layout.pages,
      layout.pagesMetadata?.pageOrder,
    );

    const bookmarks = layout.bookmarks ?? [];
    const activeBookmark: ReportBookmarkDefinitionDto | null = dto.bookmarkName
      ? (bookmarks.find((b) => b.name === dto.bookmarkName) ?? null)
      : null;

    const requestedPageName =
      dto.pageName ??
      activeBookmark?.explorationState?.activeSection ??
      layout.pagesMetadata?.activePageName ??
      orderedPages[0].name;

    const renderedPages: RenderedPageView[] = orderedPages.map((page) =>
      this.renderPage(page, activeBookmark),
    );

    const activePage =
      renderedPages.find((p) => p.name === requestedPageName) ?? renderedPages[0];

    const tables =
      layout.extractedMetadata?.tables ??
      Array.from(
        new Set(
          renderedPages.flatMap((p) =>
            p.visuals.flatMap((v) => [
              ...v.measures.map((m) => m.table),
              ...v.categories.map((c) => c.table),
            ]),
          ),
        ),
      );

    const measures =
      (layout.extractedMetadata?.measures ?? []).map((m) => ({
        name: m.name,
        table: m.table,
        expression: m.expression ?? null,
        description: m.description ?? null,
      })) || [];

    const columns =
      (layout.extractedMetadata?.columns ?? []).map((c) => ({
        name: c.name,
        table: c.table,
        dataType: c.dataType ?? null,
        description: c.description ?? null,
      })) || [];

    return {
      viewedAt: new Date().toISOString(),
      reportName: layout.reportName,
      artifactType: layout.artifactType ?? 'report',
      organizationId: layout.organizationId ?? null,
      semanticModelId: layout.semanticModelId ?? null,
      aiUsed: Boolean(layout.aiUsed),
      summary:
        layout.summary ??
        `Report "${layout.reportName}" with ${renderedPages.length} page(s) and ${activePage.visualCount} visual(s) on active page "${activePage.displayName}".`,
      activePageName: activePage.name,
      activeBookmarkName: activeBookmark?.name ?? null,
      availablePages: renderedPages.map((p) => ({
        name: p.name,
        displayName: p.displayName,
        visualCount: p.visualCount,
      })),
      availableBookmarks: bookmarks.map((b) => ({
        name: b.name,
        displayName: b.displayName,
        activeSection: b.explorationState.activeSection,
      })),
      semanticBindings: {
        tables,
        measures,
        columns,
      },
      activePage,
      pages: renderedPages,
    };
  }

  private orderPages(
    pages: ReportPageDefinitionDto[],
    pageOrder?: string[],
  ): ReportPageDefinitionDto[] {
    if (!pageOrder || pageOrder.length === 0) {
      return [...pages];
    }

    const rank = new Map<string, number>();
    pageOrder.forEach((name, idx) => rank.set(name, idx));

    return [...pages].sort((a, b) => {
      const ra = rank.has(a.name) ? rank.get(a.name)! : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.name) ? rank.get(b.name)! : Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }

  private renderPage(
    page: ReportPageDefinitionDto,
    activeBookmark: ReportBookmarkDefinitionDto | null,
  ): RenderedPageView {
    const pageWidth = Math.max(1, page.width);
    const pageHeight = Math.max(1, page.height);
    const bookmarkSection =
      activeBookmark?.explorationState?.sections?.[page.name];

    const sortedContainers = [...page.visualContainers].sort(
      (a, b) => a.position.z - b.position.z,
    );

    const visuals: RenderedVisualItem[] = sortedContainers.map(
      (container, idx) => {
        const bookmarkMode =
          bookmarkSection?.visualContainers?.[container.name]?.singleVisual
            ?.display?.mode;
        const visibility: 'visible' | 'hidden' =
          bookmarkMode === 'hidden' ? 'hidden' : 'visible';

        const x = container.position.x;
        const y = container.position.y;
        const width = container.position.width;
        const height = container.position.height;

        return {
          name: container.name,
          title: container.visual.title?.trim() || container.name,
          subtitle: container.visual.subtitle?.trim() || null,
          visualType: container.visual.visualType,
          howCreated: container.howCreated ?? null,
          visibility,
          position: {
            x,
            y,
            z: container.position.z,
            width,
            height,
            tabOrder: container.position.tabOrder ?? idx + 1,
          },
          normalizedBounds: {
            leftPct: Number(((x / pageWidth) * 100).toFixed(2)),
            topPct: Number(((y / pageHeight) * 100).toFixed(2)),
            widthPct: Number(((width / pageWidth) * 100).toFixed(2)),
            heightPct: Number(((height / pageHeight) * 100).toFixed(2)),
          },
          measures: container.visual.queryBindings?.measures ?? [],
          categories: container.visual.queryBindings?.categories ?? [],
        };
      },
    );

    return {
      name: page.name,
      displayName: page.displayName,
      width: page.width,
      height: page.height,
      displayOption:
        page.displayOption ??
        activeBookmark?.explorationState?.sections?.[page.name]
          ? 'FitToPage'
          : 'FitToPage',
      visualCount: visuals.length,
      visibleVisualCount: visuals.filter((v) => v.visibility === 'visible')
        .length,
      visuals,
    };
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
