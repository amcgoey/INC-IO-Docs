import type { UiViewAction, UiViewSection, UiViewWidget } from '../domain';
import type { SelectionItem, SelectionState } from '../ports';

export interface FileSelectionOptions {
  sectionHeader?: string | undefined;
  collapsible?: boolean | undefined;
  emptyText?: string | undefined;
  inputName?: string | undefined;
  formData?: Record<string, unknown> | undefined;
  itemDropdown?: {
    name: string;
    label?: string | undefined;
    items?: SelectionItem[] | undefined;
    onChangeAction?: UiViewAction | undefined;
  } | undefined;
  pickerLaunch?: {
    contextKey: string;
    host: 'drive' | 'gmail';
  } | undefined;
  toggleInput?: {
    name: string;
    text: string;
    value?: string | undefined;
    onChangeAction?: UiViewAction | undefined;
  } | undefined;
}

export function buildFileSelectionSection(
  selectionState?: SelectionState | SelectionItem[],
  options?: FileSelectionOptions
): UiViewSection {
  const header = options?.sectionHeader ?? 'File Selection';
  const collapsible = options?.collapsible ?? true;
  const emptyText = options?.emptyText ?? 'No files selected.';
  const inputName = options?.inputName ?? 'SelectFiles';

  const normSelectionState = Array.isArray(selectionState)
    ? { files: selectionState, threadMessages: undefined }
    : selectionState;
  const files = normSelectionState?.files;
  const threadMessages = normSelectionState?.threadMessages;

  const widgets: UiViewWidget[] = [];

  const itemDropdownItems = options?.itemDropdown?.items ?? threadMessages;
  if (options?.itemDropdown && itemDropdownItems && itemDropdownItems.length > 0) {
    widgets.push({
      selectionInput: {
        name: options.itemDropdown.name,
        ...(options.itemDropdown.label !== undefined
          ? { label: options.itemDropdown.label }
          : {}),
        type: 'DROPDOWN',
        items: itemDropdownItems,
        ...(options.itemDropdown.onChangeAction
          ? { onChangeAction: options.itemDropdown.onChangeAction }
          : {}),
      },
    });
  }

  if (!files || files.length === 0) {
    widgets.push({
      textParagraph: {
        text: emptyText,
      },
    });
  } else {
    widgets.push({
      selectionInput: {
        name: inputName,
        type: 'CHECK_BOX',
        items: files,
      },
    });
  }

  if (options?.pickerLaunch) {
    widgets.push(
      {
        buttonList: {
          buttons: [
            {
              text: 'Browse / Upload Files',
              onClick: {
                pickerLaunch: options.pickerLaunch,
              },
            },
          ],
        },
      },
      {
        textParagraph: {
          text: 'Selecting files reloads this card and resets unsaved edits.',
        },
      }
    );
  }

  if (options?.toggleInput) {
    widgets.push({
      selectionInput: {
        name: options.toggleInput.name,
        type: 'SWITCH',
        items: [
          {
            text: options.toggleInput.text,
            value: options.toggleInput.value ?? 'true',
            selected: Boolean(options.formData?.[options.toggleInput.name]),
          },
        ],
        ...(options.toggleInput.onChangeAction
          ? { onChangeAction: options.toggleInput.onChangeAction }
          : {}),
      },
    });
  }

  return {
    header,
    collapsible,
    widgets,
  };
}
