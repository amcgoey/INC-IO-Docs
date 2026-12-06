import type { UiViewSection } from '../domain';

export interface DocumentAdminOptions {
  header?: string | undefined;
  actionParameters?: Record<string, unknown> | undefined;
}

export function buildDocumentAdminSection(options?: DocumentAdminOptions): UiViewSection {
  const viewJsonParams =
    options?.actionParameters && Object.keys(options.actionParameters).length > 0
      ? options.actionParameters
      : undefined;
  const buttons = [
    { text: 'Refresh Document', onClick: { action: 'refresh' } },
    {
      text: 'View Raw JSON',
      onClick: {
        action: 'viewJson',
        ...(viewJsonParams ? { parameters: viewJsonParams } : {}),
      },
    },
  ];

  return {
    header: options?.header ?? 'Admin',
    collapsible: true,
    widgets: [
      {
        buttonList: {
          buttons,
        },
      },
    ],
  };
}
