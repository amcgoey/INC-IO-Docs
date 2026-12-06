import { describe, it, expect } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { UiViewSectionSchema } from '../domain';
import { buildFileSelectionSection } from './file-selection';
import type { SelectionItem } from '../ports';

describe('File Selection Block', () => {
  const sampleFiles: SelectionItem[] = [
    { text: 'Proposal.pdf', value: 'file-1', selected: true },
    { text: 'Contract.pdf', value: 'file-2', selected: true },
  ];

  it('renders a collapsible section with CHECK_BOX selectionInput when files are provided', () => {
    const section = buildFileSelectionSection(sampleFiles);

    expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
    expect(section.header).toBe('File Selection');
    expect(section.collapsible).toBe(true);
    expect(section.uncollapsibleWidgetsCount).toBeUndefined();
    expect(section.widgets).toHaveLength(1);

    const widget = section.widgets[0];
    expect(widget.selectionInput).toBeDefined();
    expect(widget.selectionInput?.name).toBe('SelectFiles');
    expect(widget.selectionInput?.type).toBe('CHECK_BOX');
    expect(widget.selectionInput?.items).toEqual(sampleFiles);
    expect(widget.selectionInput?.label).toBeUndefined();
    expect(widget.selectionInput?.onChangeAction).toBeUndefined();
  });

  it('renders a collapsible section with textParagraph when files array is empty', () => {
    const section = buildFileSelectionSection([]);

    expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
    expect(section.header).toBe('File Selection');
    expect(section.collapsible).toBe(true);
    expect(section.widgets).toHaveLength(1);

    const widget = section.widgets[0];
    expect(widget.textParagraph).toBeDefined();
    expect(widget.textParagraph?.text).toBe('No files selected.');
    expect(widget.selectionInput).toBeUndefined();
  });

  it('renders textParagraph fallback when files argument is undefined', () => {
    const section = buildFileSelectionSection(undefined);

    expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
    expect(section.header).toBe('File Selection');
    expect(section.collapsible).toBe(true);
    expect(section.widgets).toHaveLength(1);
    expect(section.widgets[0].textParagraph?.text).toBe('No files selected.');
  });

  it('respects custom options for sectionHeader, collapsible, inputName, and emptyText', () => {
    const customWithFiles = buildFileSelectionSection(sampleFiles, {
      sectionHeader: 'Attached Documents',
      collapsible: false,
      inputName: 'CustomFiles',
    });

    expect(Value.Check(UiViewSectionSchema, customWithFiles)).toBe(true);
    expect(customWithFiles.header).toBe('Attached Documents');
    expect(customWithFiles.collapsible).toBe(false);
    expect(customWithFiles.widgets[0].selectionInput?.name).toBe('CustomFiles');

    const customEmpty = buildFileSelectionSection([], {
      sectionHeader: 'Attached Documents',
      collapsible: false,
      emptyText: 'Nothing to see here.',
    });

    expect(Value.Check(UiViewSectionSchema, customEmpty)).toBe(true);
    expect(customEmpty.header).toBe('Attached Documents');
    expect(customEmpty.collapsible).toBe(false);
    expect(customEmpty.widgets[0].textParagraph?.text).toBe('Nothing to see here.');
  });

  it('normalizes SelectionState object input correctly', () => {
    const selectionState = {
      spaceTypes: [],
      spaces: [],
      documentTypes: [],
      files: sampleFiles,
    };

    const section = buildFileSelectionSection(selectionState);

    expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
    expect(section.header).toBe('File Selection');
    expect(section.widgets[0].selectionInput?.items).toEqual(sampleFiles);
  });

  it('handles SelectionState with undefined or empty files by rendering fallback', () => {
    const stateEmptyFiles = {
      spaceTypes: [],
      spaces: [],
      documentTypes: [],
      files: [],
    };
    const sectionEmpty = buildFileSelectionSection(stateEmptyFiles);
    expect(sectionEmpty.widgets[0].textParagraph?.text).toBe('No files selected.');

    const stateUndefinedFiles = {
      spaceTypes: [],
      spaces: [],
      documentTypes: [],
    };
    const sectionUndefined = buildFileSelectionSection(stateUndefinedFiles);
    expect(sectionUndefined.widgets[0].textParagraph?.text).toBe('No files selected.');
  });

  describe('toggleInput option', () => {
    it('appends SWITCH widget below file selection checkbox when files are present', () => {
      const section = buildFileSelectionSection(sampleFiles, {
        formData: { SaveEmailToPdf: true },
        toggleInput: {
          name: 'SaveEmailToPdf',
          text: 'Save Email to PDF',
          value: 'true',
        },
      });

      expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
      expect(section.widgets).toHaveLength(2);

      // First widget: files checklist
      expect(section.widgets[0].selectionInput?.name).toBe('SelectFiles');
      expect(section.widgets[0].selectionInput?.type).toBe('CHECK_BOX');
      expect(section.widgets[0].selectionInput?.items).toEqual(sampleFiles);

      // Second widget: SWITCH toggle
      const switchWidget = section.widgets[1].selectionInput;
      expect(switchWidget).toBeDefined();
      expect(switchWidget?.name).toBe('SaveEmailToPdf');
      expect(switchWidget?.type).toBe('SWITCH');
      expect(switchWidget?.items).toEqual([
        { text: 'Save Email to PDF', value: 'true', selected: true },
      ]);
    });

    it('appends SWITCH widget below emptyText textParagraph when files array is empty', () => {
      const section = buildFileSelectionSection([], {
        emptyText: 'No attachments found.',
        formData: { SaveEmailToPdf: false },
        toggleInput: {
          name: 'SaveEmailToPdf',
          text: 'Save Email to PDF',
          value: 'true',
        },
      });

      expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
      expect(section.widgets).toHaveLength(2);

      // First widget: empty text
      expect(section.widgets[0].textParagraph?.text).toBe('No attachments found.');

      // Second widget: SWITCH toggle with selected false
      const switchWidget = section.widgets[1].selectionInput;
      expect(switchWidget).toBeDefined();
      expect(switchWidget?.name).toBe('SaveEmailToPdf');
      expect(switchWidget?.type).toBe('SWITCH');
      expect(switchWidget?.items).toEqual([
        { text: 'Save Email to PDF', value: 'true', selected: false },
      ]);
    });

    it('defaults value to true and includes onChangeAction when provided', () => {
      const section = buildFileSelectionSection([], {
        formData: {},
        toggleInput: {
          name: 'SaveEmailToPdf',
          text: 'Save Email to PDF',
          onChangeAction: { action: 'onTogglePdf' },
        },
      });

      expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
      const switchWidget = section.widgets[1].selectionInput;
      expect(switchWidget?.items?.[0].value).toBe('true');
      expect(switchWidget?.items?.[0].selected).toBe(false);
      expect(switchWidget?.onChangeAction).toEqual({ action: 'onTogglePdf' });
    });
  });

  describe('itemDropdown option', () => {
    it('renders itemDropdown above SelectFiles and toggleInput when threadMessages are provided', () => {
      const threadMessages: SelectionItem[] = [
        { text: '(1) Alice | 261020', value: 'msg-1', selected: true },
        { text: '(2) Bob | 261019', value: 'msg-2', selected: false },
      ];

      const section = buildFileSelectionSection(
        {
          spaceTypes: [],
          spaces: [],
          documentTypes: [],
          files: sampleFiles,
          threadMessages,
        },
        {
          collapsible: false,
          formData: {
            SelectEmailMessage: 'msg-1',
          },
          itemDropdown: {
            name: 'SelectEmailMessage',
            label: 'Email',
            onChangeAction: { action: 'onEmailMessageChange' },
          },
          toggleInput: {
            name: 'SaveEmailToPdf',
            text: 'Save Email to PDF',
            value: 'true',
          },
        }
      );

      expect(Value.Check(UiViewSectionSchema, section)).toBe(true);
      expect(section.collapsible).toBe(false);
      expect(section.widgets).toHaveLength(3);
      // Widget 0: itemDropdown
      expect(section.widgets[0].selectionInput?.name).toBe('SelectEmailMessage');
      expect(section.widgets[0].selectionInput?.label).toBe('Email');
      expect(section.widgets[0].selectionInput?.type).toBe('DROPDOWN');
      expect(section.widgets[0].selectionInput?.items).toEqual(threadMessages);
      expect(section.widgets[0].selectionInput?.onChangeAction).toEqual({
        action: 'onEmailMessageChange',
      });
      // Widget 1: CHECK_BOX
      expect(section.widgets[1].selectionInput?.name).toBe('SelectFiles');
      // Widget 2: SWITCH
      expect(section.widgets[2].selectionInput?.name).toBe('SaveEmailToPdf');
    });

    it('omits itemDropdown when itemDropdown option is not provided or items are empty', () => {
      const section = buildFileSelectionSection(
        {
          spaceTypes: [],
          spaces: [],
          documentTypes: [],
          files: sampleFiles,
          threadMessages: [],
        },
        {
          itemDropdown: {
            name: 'SelectEmailMessage',
            label: 'Email',
          },
        }
      );

      expect(section.widgets).toHaveLength(1);
      expect(section.widgets[0].selectionInput?.name).toBe('SelectFiles');
    });

    it('renders Browse / Upload Files pickerLaunch button and inline reload warning before SaveEmailToPdf when pickerLaunch is provided, and omits both when absent', () => {
      const withPicker = buildFileSelectionSection(
        {
          spaceTypes: [],
          spaces: [],
          documentTypes: [],
          files: sampleFiles,
          threadMessages: [{ text: '(1) Alice | 261019', value: 'msg-1', selected: true }],
        },
        {
          collapsible: false,
          formData: { SelectEmailMessage: 'msg-1' },
          itemDropdown: {
            name: 'SelectEmailMessage',
            label: 'Email',
            onChangeAction: { action: 'onEmailMessageChange' },
          },
          pickerLaunch: {
            contextKey: 'gmail:message:msg-1',
            host: 'gmail',
          },
          toggleInput: {
            name: 'SaveEmailToPdf',
            text: 'Save Email to PDF',
            value: 'true',
          },
        }
      );

      expect(Value.Check(UiViewSectionSchema, withPicker)).toBe(true);
      expect(withPicker.widgets).toHaveLength(5);
      expect(withPicker.widgets[0].selectionInput?.name).toBe('SelectEmailMessage');
      expect(withPicker.widgets[1].selectionInput?.name).toBe('SelectFiles');
      expect(withPicker.widgets[2].buttonList?.buttons).toEqual([
        {
          text: 'Browse / Upload Files',
          onClick: {
            pickerLaunch: {
              contextKey: 'gmail:message:msg-1',
              host: 'gmail',
            },
          },
        },
      ]);
      expect(withPicker.widgets[3].textParagraph?.text).toBe(
        'Selecting files reloads this card and resets unsaved edits.'
      );
      expect(withPicker.widgets[4].selectionInput?.name).toBe('SaveEmailToPdf');
    });
  });
});

