import type { UiViewButton, UiViewSection, UiViewWidget } from '../domain';
import type { DocumentLogPanelContext, DocumentLogPanelEntry } from '../ports';
import { PRIMARY_ACTION_BUTTON_COLOR, escapeCardHtml } from './common';

export const SELECT_DOCUMENT_LOG_KEY = 'SelectDocumentLog';
const MAX_HISTORY_ROWS_CAP = 20;

export interface DocumentLogSectionOptions {
  sectionHeader?: string | undefined;
  maxWidgets?: number | undefined;
  actionParameters?: Record<string, unknown> | undefined;
}

function toOptionalActionParameters(
  actionParameters: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  return actionParameters !== undefined && Object.keys(actionParameters).length > 0
    ? actionParameters
    : undefined;
}

function buildCheckHistoryButton(
  actionParameters: Record<string, unknown> | undefined
): UiViewButton {
  const params = toOptionalActionParameters(actionParameters);
  return {
    text: 'Check History',
    onClick: {
      action: 'onFormChange',
      ...(params !== undefined ? { parameters: params } : {}),
    },
  };
}

function buildOpenLinkButton(text: string, url: string) {
  return {
    text,
    onClick: {
      openLink: {
        url,
        openAs: 'FULL_SIZE' as const,
      },
    },
  };
}

function buildActiveLogBottomLabel(context: DocumentLogPanelContext): string | undefined {
  if (context.readStatus === undefined) {
    return undefined;
  }

  const plainIdGroup = context.idGroup?.trim() || undefined;
  switch (context.readStatus) {
    case 'idle_incomplete_id':
      return 'Enter ID fields for history';
    case 'read_error':
      return 'History unavailable';
    case 'ready':
    case 'partial_hydration': {
      const count = context.entries?.length ?? 0;
      const countText =
        count === 0 ? 'No prior entries' : `${count} ${count === 1 ? 'entry' : 'entries'}`;
      return plainIdGroup ? `${countText} for ${plainIdGroup}` : countText;
    }
  }
}

function buildHistoryEntryWidget(entry: DocumentLogPanelEntry): UiViewWidget {
  const trimmedUri = entry.fileUri?.trim();
  return {
    decoratedText: {
      ...(entry.topLabel !== undefined && entry.topLabel.length > 0
        ? { topLabel: entry.topLabel }
        : {}),
      text: entry.text,
      wrapText: true,
      ...(entry.bottomLabel !== undefined && entry.bottomLabel.length > 0
        ? { bottomLabel: entry.bottomLabel }
        : {}),
      ...(trimmedUri && trimmedUri.length > 0
        ? { button: buildOpenLinkButton('Open', trimmedUri) }
        : {}),
    },
  };
}

/**
 * Appends pre-submit read status, warning banners, empty-history guidance, and newest-first
 * collapsible `idGroup` history rows onto `widgets`, enforcing the 20-row history cap and
 * overflow-first `maxWidgets` budget so the card stays strictly <= 100 widgets.
 */
function appendReadStateAndHistoryWidgets(params: {
  context: DocumentLogPanelContext;
  widgets: UiViewWidget[];
  maxWidgets: number | undefined;
  actionParameters: Record<string, unknown> | undefined;
}): { renderedHistoryRows: number; uncollapsibleCount: number } {
  const { context, widgets, maxWidgets, actionParameters } = params;
  if (context.readStatus === undefined) {
    return { renderedHistoryRows: 0, uncollapsibleCount: 0 };
  }

  const plainIdGroup = context.idGroup?.trim() || undefined;
  const checkHistoryButton = buildCheckHistoryButton(actionParameters);

  if (context.readStatus === 'idle_incomplete_id') {
    const missingFields = (context.missingIdFields ?? [])
      .map((field) => field.trim())
      .filter((field) => field.length > 0);
    const guidance =
      missingFields.length > 0
        ? `Enter ${missingFields.map((field) => `<b>${escapeCardHtml(field)}</b>`).join(', ')} for history.`
        : 'Enter ID fields for history.';
    widgets.push({
      decoratedText: {
        text: guidance,
        wrapText: true,
        button: checkHistoryButton,
      },
    });
    return { renderedHistoryRows: 0, uncollapsibleCount: 0 };
  }

  if (context.readStatus === 'read_error') {
    const detail = context.readErrorMessage?.trim();
    const escapedErr = detail
      ? escapeCardHtml(detail)
      : 'Unable to load Document Log history right now.';
    const idSuffix = plainIdGroup ? ` for ${escapeCardHtml(plainIdGroup)}` : '';
    widgets.push({
      decoratedText: {
        text: `<font color="#b06000"><b>History unavailable${idSuffix}:</b></font> ${escapedErr}`,
        wrapText: true,
        button: checkHistoryButton,
      },
    });
    return { renderedHistoryRows: 0, uncollapsibleCount: 0 };
  }

  const hasPartialWarning = context.readStatus === 'partial_hydration';
  if (hasPartialWarning) {
    const warningMessages = (context.warningMessages ?? [])
      .map((msg) => msg.trim())
      .filter((msg) => msg.length > 0);
    const bannerText =
      warningMessages.length > 0
        ? `<font color="#b06000"><b>Partial read (${warningMessages.length} ${warningMessages.length === 1 ? 'warning' : 'warnings'}):</b></font> ${warningMessages.map((msg) => escapeCardHtml(msg)).join('<br>')}`
        : '<font color="#b06000"><b>Partial read:</b></font> Some rows in the Document Log could not be fully validated.';
    widgets.push({ textParagraph: { text: bannerText } });
  }

  const entries = context.entries ?? [];
  if (entries.length === 0) {
    widgets.push({
      decoratedText: {
        text: plainIdGroup
          ? `No history for <b>${escapeCardHtml(plainIdGroup)}</b>.`
          : 'No prior history.',
        wrapText: true,
        button: checkHistoryButton,
      },
    });
    return { renderedHistoryRows: 0, uncollapsibleCount: 0 };
  }

  widgets.push({
    decoratedText: {
      text: plainIdGroup
        ? `History for <b>${escapeCardHtml(plainIdGroup)}</b>`
        : 'Document Log history',
      wrapText: true,
      button: checkHistoryButton,
    },
  });

  const logFixedWidgets = widgets.length;
  let displayCount: number;
  let showOverflowNotice: boolean;

  if (maxWidgets !== undefined) {
    const rawBudget = Math.max(0, maxWidgets - logFixedWidgets);
    const maxWithoutOverflow = Math.min(MAX_HISTORY_ROWS_CAP, rawBudget);
    if (entries.length <= maxWithoutOverflow) {
      displayCount = entries.length;
      showOverflowNotice = false;
    } else if (rawBudget >= 1) {
      displayCount = Math.max(0, Math.min(MAX_HISTORY_ROWS_CAP, rawBudget - 1));
      showOverflowNotice = true;
    } else {
      displayCount = 0;
      showOverflowNotice = false;
    }
  } else if (entries.length <= MAX_HISTORY_ROWS_CAP) {
    displayCount = entries.length;
    showOverflowNotice = false;
  } else {
    displayCount = MAX_HISTORY_ROWS_CAP;
    showOverflowNotice = true;
  }

  for (const entry of entries.slice(0, displayCount)) {
    widgets.push(buildHistoryEntryWidget(entry));
  }

  if (showOverflowNotice) {
    widgets.push({
      decoratedText: {
        text: `Showing ${displayCount} of ${entries.length} entries`,
        wrapText: true,
        ...(context.activeCandidate
          ? { button: buildOpenLinkButton('Open Log', context.activeCandidate.url) }
          : {}),
      },
    });
  }

  return {
    renderedHistoryRows: displayCount,
    uncollapsibleCount: logFixedWidgets,
  };
}

/**
 * Pure, host- and trigger-agnostic UiBlock presenting DocumentLog resolution state
 * and collapsible prior `idGroup` history between File Selection and Document Data.
 */
export function buildDocumentLogSection(
  context: DocumentLogPanelContext | undefined,
  options?: DocumentLogSectionOptions
): UiViewSection | undefined {
  if (!context) {
    return undefined;
  }

  const maxWidgets =
    options?.maxWidgets !== undefined
      ? Number.isNaN(options.maxWidgets)
        ? 0
        : Math.floor(options.maxWidgets)
      : undefined;

  if (maxWidgets !== undefined && maxWidgets <= 0) {
    return undefined;
  }

  const header = options?.sectionHeader ?? 'Document Log';
  const widgets: UiViewWidget[] = [];
  const plainSpace = context.spaceName?.trim() || undefined;
  const plainFolder = context.targetFolderPath?.trim() || undefined;
  const escapedSpace = plainSpace ? escapeCardHtml(plainSpace) : undefined;
  let renderedHistoryRows = 0;
  let uncollapsibleCount = 0;

  switch (context.status) {
    case 'missing_space': {
      widgets.push({
        textParagraph: {
          text: 'Select a <b>Document Space</b> to locate or create a Document Log.',
        },
      });
      break;
    }

    case 'discovery_error': {
      const detail = context.discoveryErrorMessage?.trim();
      const escapedMsg = detail
        ? escapeCardHtml(detail)
        : 'Unable to check for a Document Log right now.';
      widgets.push({
        textParagraph: {
          text: `<font color="#b06000"><b>Document Log lookup unavailable:</b></font> ${escapedMsg}`,
        },
      });
      break;
    }

    case 'missing': {
      const targetFile = context.targetFileName?.trim() || 'Document Log';
      const escapedFile = escapeCardHtml(targetFile);
      widgets.push({
        decoratedText: {
          topLabel: plainSpace ? `No Document Log in ${plainSpace}` : 'No Document Log found',
          text: escapedSpace
            ? `Create <b>${escapedFile}</b> in <b>${escapedSpace}</b>`
            : `Create <b>${escapedFile}</b>`,
          wrapText: true,
          ...(plainFolder !== undefined ? { bottomLabel: `Folder: ${plainFolder}` } : {}),
        },
      });
      const actionParams = toOptionalActionParameters(options?.actionParameters);
      widgets.push({
        buttonList: {
          buttons: [
            {
              text: 'Copy Log',
              color: PRIMARY_ACTION_BUTTON_COLOR,
              onClick: {
                action: 'copyDocumentLog',
                ...(actionParams !== undefined ? { parameters: actionParams } : {}),
              },
            },
          ],
        },
      });
      break;
    }

    case 'resolved': {
      const active = context.activeCandidate;
      const bottomLabel = buildActiveLogBottomLabel(context);
      widgets.push({
        decoratedText: {
          topLabel: plainSpace ? `Active Document Log · ${plainSpace}` : 'Active Document Log',
          text: active ? `<b>${escapeCardHtml(active.name)}</b>` : 'Document Log resolved',
          wrapText: true,
          ...(bottomLabel !== undefined ? { bottomLabel } : {}),
          ...(active ? { button: buildOpenLinkButton('Open Log', active.url) } : {}),
        },
      });
      const historyStats = appendReadStateAndHistoryWidgets({
        context,
        widgets,
        maxWidgets,
        actionParameters: options?.actionParameters,
      });
      renderedHistoryRows = historyStats.renderedHistoryRows;
      uncollapsibleCount = historyStats.uncollapsibleCount;
      break;
    }

    case 'ambiguous': {
      const candidateOptions = context.candidateOptions ?? [];
      const onChangeParams = toOptionalActionParameters(options?.actionParameters);
      if (candidateOptions.length > 0) {
        widgets.push({
          selectionInput: {
            name: SELECT_DOCUMENT_LOG_KEY,
            label: `Document Log (${candidateOptions.length} found)`,
            type: 'DROPDOWN',
            items: candidateOptions,
            onChangeAction: {
              action: 'onFormChange',
              ...(onChangeParams !== undefined ? { parameters: onChangeParams } : {}),
            },
          },
        });
      }
      const active = context.activeCandidate;
      if (active) {
        const bottomLabel = buildActiveLogBottomLabel(context);
        widgets.push({
          decoratedText: {
            topLabel: plainSpace ? `Active Document Log · ${plainSpace}` : 'Active Document Log',
            text: `<b>${escapeCardHtml(active.name)}</b>`,
            wrapText: true,
            ...(bottomLabel !== undefined ? { bottomLabel } : {}),
            button: buildOpenLinkButton('Open Log', active.url),
          },
        });
        const historyStats = appendReadStateAndHistoryWidgets({
          context,
          widgets,
          maxWidgets,
          actionParameters: options?.actionParameters,
        });
        renderedHistoryRows = historyStats.renderedHistoryRows;
        uncollapsibleCount = historyStats.uncollapsibleCount;
      } else if (candidateOptions.length === 0) {
        widgets.push({
          textParagraph: {
            text: escapedSpace
              ? `<font color="#b06000"><b>Multiple Document Logs found</b></font> in <b>${escapedSpace}</b>.`
              : '<font color="#b06000"><b>Multiple Document Logs found.</b></font>',
          },
        });
      }
      break;
    }
  }

  const finalWidgets =
    maxWidgets !== undefined && widgets.length > maxWidgets
      ? widgets.slice(0, maxWidgets)
      : widgets;

  if (finalWidgets.length === 0) {
    return undefined;
  }

  return {
    header,
    widgets: finalWidgets,
    ...(renderedHistoryRows >= 1
      ? {
          collapsible: true,
          uncollapsibleWidgetsCount: uncollapsibleCount,
        }
      : {}),
  };
}
