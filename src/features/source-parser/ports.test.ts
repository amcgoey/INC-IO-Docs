import { describe, it, expect } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import {
  DriveHierarchyNodeSchema,
  DriveItemHierarchySchema,
  DriveSourceShortcutDetailsSchema,
  DriveSourceFileMetadataSchema,
  SourceItemDescriptorSchema,
  CandidateSpaceDescriptorSchema,
  SourceContextSchema,
  InferredRoutingResultSchema,
  ExtractFieldsRequestSchema,
  ExtractedFieldsResultSchema,
  SourceParserSpaceTypeConfigSchema,
  GmailFieldRuleOrListSchema,
  GmailExtractorRuleSchema,
  DriveExtractSourceSchema,
  FieldCandidateNormalizeSchema,
  DriveFieldRuleOrListSchema,
  DriveExtractorRuleSchema,
  FormExtractorRuleSchema,
  DocumentFormFieldFormatSchema,
  DocumentFormFieldBindingSchema,
  DocumentFormSchemaSchema,
  SUPPORTED_FORM_MIME_TYPES,
  FormExtractTargetSchema,
  FormFieldValueSchema,
  FormExtractOutcomeSchema,
  FormTemplateTokenSchema,
  ParsedFormTemplateSchema,
  MustacheTemplateTokenSchema,
  ParsedMustacheTemplateSchema,
  SourceExtractorRuleSchema,
  ParseTargetDocumentFieldSchema,
  ParseTargetCalculatedFieldSchema,
  ParseTargetDocumentOptionTupleSchema,
  ParseTargetDocumentSchemaSchema,
} from './ports';

describe('SourceParser ports and schemas', () => {
  it('validates DriveHierarchyNodeSchema', () => {
    expect(
      Value.Check(DriveHierarchyNodeSchema, {
        id: 'node-1',
        name: 'Folder',
        mimeType: 'application/vnd.google-apps.folder',
      })
    ).toBe(true);

    expect(
      Value.Check(DriveHierarchyNodeSchema, {
        id: 'node-1',
        name: 'File.pdf',
        createdTime: '2026-10-18T12:00:00Z',
        modifiedTime: '2026-10-19T23:30:00Z',
      })
    ).toBe(true);

    expect(
      Value.Check(DriveHierarchyNodeSchema, {
        id: 'node-1',
        name: 'File.pdf',
        createdTime: undefined,
        modifiedTime: undefined,
      })
    ).toBe(true);

    expect(
      Value.Check(DriveHierarchyNodeSchema, {
        id: 'node-1',
        name: 'File.pdf',
      })
    ).toBe(true);

    expect(
      Value.Check(SourceItemDescriptorSchema, {
        id: 'item-1',
        name: 'Note.docx',
        mimeType: 'application/vnd.google-apps.document',
        origin: 'drive',
      })
    ).toBe(true);

    for (const validOrigin of ['drive', 'uploaded', 'gmail-attachment', 'email-pdf'] as const) {
      expect(
        Value.Check(SourceItemDescriptorSchema, {
          id: 'item-1',
          origin: validOrigin,
        })
      ).toBe(true);
    }

    expect(
      Value.Check(SourceItemDescriptorSchema, {
        id: 'item-1',
        name: 'MissingOrigin.pdf',
      })
    ).toBe(false);

    expect(
      Value.Check(SourceItemDescriptorSchema, {
        id: 'item-1',
        origin: 'unknown',
      })
    ).toBe(false);

    expect('isDriveUrl' in SourceContextSchema.properties).toBe(false);

    expect(
      Value.Check(CandidateSpaceDescriptorSchema, {
        id: 'space-1',
        name: 'Project Alpha',
        typeId: 'projects',
        abstractStorageId: 'drive-folder-1',
      })
    ).toBe(true);

    expect(Value.Check(DriveHierarchyNodeSchema, { id: '' })).toBe(false);
  });

  it('validates DriveItemHierarchySchema', () => {
    expect(
      Value.Check(DriveItemHierarchySchema, {
        item: { id: 'item-1', name: 'File.pdf' },
        driveId: 'drive-123',
        driveName: 'Project Drive',
        ancestors: [{ id: 'parent-1', name: 'Parent' }],
      })
    ).toBe(true);

    expect(
      Value.Check(DriveItemHierarchySchema, {
        item: { id: 'item-1', name: 'File.pdf' },
        ancestors: [],
      })
    ).toBe(true);
  });

  it('validates DriveSourceShortcutDetailsSchema and DriveSourceFileMetadataSchema', () => {
    expect(
      Value.Check(DriveSourceShortcutDetailsSchema, {
        targetId: 'target-1',
        targetMimeType: 'application/pdf',
      })
    ).toBe(true);

    expect(
      Value.Check(DriveSourceShortcutDetailsSchema, {
        targetId: undefined,
        targetMimeType: undefined,
      })
    ).toBe(true);

    expect(
      Value.Check(DriveSourceFileMetadataSchema, {
        id: 'file-1',
        name: 'Submittal.pdf',
        parents: ['folder-1'],
        mimeType: 'application/pdf',
        webViewLink: 'https://drive.google.com/file/d/file-1/view',
        driveId: 'drive-1',
        createdTime: '2026-11-01T10:00:00Z',
        modifiedTime: '2026-11-02T10:00:00Z',
        shortcutDetails: { targetId: 'target-1' },
      })
    ).toBe(true);

    expect(
      Value.Check(DriveSourceFileMetadataSchema, {
        id: 'file-2',
        name: 'Minimal.pdf',
        parents: undefined,
        mimeType: undefined,
        shortcutDetails: undefined,
      })
    ).toBe(true);

    expect(Value.Check(DriveSourceFileMetadataSchema, { id: '', name: 'Bad' })).toBe(false);
    expect(Value.Check(DriveSourceFileMetadataSchema, { id: 'file-3', name: '' })).toBe(false);
  });

  it('validates SourceContextSchema including email metadata (Ticket #292)', () => {
    expect(
      Value.Check(SourceContextSchema, {
        items: [{ id: 'file-1', name: 'Doc.pdf', origin: 'drive' }],
        candidateSpaces: [{ id: 'sp-1', name: 'Space 1' }],
        email: {
          id: 'msg-1',
          threadId: 'th-1',
          subject: 'Submittal Review',
          from: 'Sender <sender@example.com>',
          to: 'Recipient <recipient@example.com>',
          cc: 'CC <cc@example.com>',
          date: 'Mon, 19 Oct 2026 14:00:00 -0400',
          plainTextBody: 'Body text',
          htmlBody: '<p>Body text</p>',
          labels: ['Projects/123 Main St', 'INBOX'],
          attachments: [{ id: 'att-1', name: 'Plan.pdf', mimeType: 'application/pdf' }],
        },
      })
    ).toBe(true);

    expect(
      Value.Check(SourceContextSchema, {
        email: {
          id: 'msg-2',
          threadId: undefined,
          subject: undefined,
          from: undefined,
          to: undefined,
          cc: undefined,
          date: undefined,
          plainTextBody: undefined,
          htmlBody: undefined,
          labels: undefined,
          attachments: undefined,
        },
      })
    ).toBe(true);

    expect(Value.Check(SourceContextSchema, {})).toBe(true);
  });

  it('validates InferredRoutingResultSchema', () => {
    expect(
      Value.Check(InferredRoutingResultSchema, {
        spaceTypeId: 'projects',
        spaceIdOrName: 'drive-123',
        documentTypeKey: 'submittal-ffe',
        statusMessages: ['Notice'],
      })
    ).toBe(true);

    expect(Value.Check(InferredRoutingResultSchema, {})).toBe(true);
  });

  it('validates ExtractFieldsRequestSchema and ExtractedFieldsResultSchema', () => {
    expect(
      Value.Check(ExtractFieldsRequestSchema, {
        documentTypeKey: 'communication-project',
        context: {},
      })
    ).toBe(true);

    expect(
      Value.Check(ExtractedFieldsResultSchema, {
        fields: { contact: 'Acme Corp' },
        statusMessages: ['Loaded'],
      })
    ).toBe(true);
  });

  it('validates SourceParserSpaceTypeConfigSchema', () => {
    expect(
      Value.Check(SourceParserSpaceTypeConfigSchema, {
        id: 'projects',
        displayName: 'Projects',
        spaceSchema: {
          allowedDocumentTypes: ['communication-project'],
          defaultDocumentType: 'communication-project',
        },
        storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
      })
    ).toBe(true);
  });

  it('validates GmailFieldRuleOrListSchema rejecting empty rule arrays', () => {
    expect(Value.Check(GmailFieldRuleOrListSchema, { from: 'email.date' })).toBe(true);
    expect(Value.Check(GmailFieldRuleOrListSchema, [{ from: 'email.date' }])).toBe(true);
    expect(Value.Check(GmailFieldRuleOrListSchema, [])).toBe(false);
    expect(
      Value.Check(GmailExtractorRuleSchema, {
        source: 'gmail',
        fields: { date: [] },
      })
    ).toBe(false);
  });

  it('validates DriveExtractSourceSchema, DriveExtractorRuleSchema, and FormExtractorRuleSchema (#315)', () => {
    for (const validSource of [
      'drive.fileName',
      'drive.fileNameStem',
      'drive.modifiedTime',
      'drive.createdTime',
    ]) {
      expect(Value.Check(DriveExtractSourceSchema, validSource)).toBe(true);
    }
    expect(Value.Check(DriveExtractSourceSchema, 'email.date')).toBe(false);
    expect(Value.Check(DriveExtractSourceSchema, 'drive.unknown')).toBe(false);

    expect(
      Value.Check(DriveFieldRuleOrListSchema, [
        { from: 'drive.modifiedTime', when: undefined, pattern: undefined, flags: undefined, group: undefined, normalize: undefined },
        { from: 'drive.fileNameStem', normalize: 'yymmdd' },
        { from: 'drive.createdTime' },
      ])
    ).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'yymmdd')).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'formDate')).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'digits6')).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'pad3')).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'compactAlnum')).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'revision')).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'cleanFilenameText')).toBe(true);
    expect(Value.Check(FieldCandidateNormalizeSchema, 'unknown')).toBe(false);
    expect(Value.Check(GmailFieldRuleOrListSchema, { from: 'email.subjectClean', normalize: 'yymmdd' })).toBe(true);
    expect(Value.Check(GmailFieldRuleOrListSchema, { from: 'email.subjectClean', normalize: 'formDate' })).toBe(true);
    expect(Value.Check(GmailFieldRuleOrListSchema, { from: 'email.subjectClean', normalize: 'yymmdd', lookup: true })).toBe(true);
    expect(Value.Check(DriveFieldRuleOrListSchema, { from: 'drive.fileNameStem', normalize: 'formDate' })).toBe(true);
    expect(Value.Check(DriveFieldRuleOrListSchema, { set: 'IN', normalize: 'yymmdd' })).toBe(false);
    expect(Value.Check(DriveFieldRuleOrListSchema, [])).toBe(false);
    expect(Value.Check(DriveFieldRuleOrListSchema, { from: 'drive.fileName', extraProp: true })).toBe(false);

    expect(
      Value.Check(DriveExtractorRuleSchema, {
        source: 'drive',
        name: undefined,
        match: { '==': [{ var: 'drive.isFolder' }, false] },
        fields: {
          date: [{ from: 'drive.modifiedTime' }, { from: 'drive.createdTime' }],
          contact: { from: 'drive.fileNameStem', lookup: true },
          direction: { set: 'IN' },
        },
      })
    ).toBe(true);

    expect(
      Value.Check(FormExtractorRuleSchema, {
        source: 'form',
        name: 'Cover Sheet Form',
        match: { '==': [{ var: 'drive.isFolder' }, false] },
      })
    ).toBe(true);
    expect(
      Value.Check(FormExtractorRuleSchema, {
        source: 'form',
        name: undefined,
        match: undefined,
      })
    ).toBe(true);
    expect(
      Value.Check(FormExtractorRuleSchema, {
        source: 'form',
        fields: {},
      })
    ).toBe(false);
    expect(
      Value.Check(SourceExtractorRuleSchema, {
        source: 'pdfForm',
        fields: { date: { custom: 'placeholder' } },
      })
    ).toBe(false);
    expect(
      Value.Check(SourceExtractorRuleSchema, {
        source: 'googleDoc',
        fields: { date: { custom: 'placeholder' } },
      })
    ).toBe(false);
    expect(
      Value.Check(SourceExtractorRuleSchema, {
        source: 'form',
      })
    ).toBe(true);
    expect(
      Value.Check(SourceExtractorRuleSchema, {
        source: 'drive',
        fields: { date: { custom: 'placeholder' } },
      })
    ).toBe(false);
  });

  it('validates DocumentFormSchema, FormExtractorPort DTOs, and FormTemplateParserPort DTOs (#315)', () => {
    expect(SUPPORTED_FORM_MIME_TYPES).toEqual([
      'application/pdf',
      'application/vnd.google-apps.document',
    ]);

    expect(Value.Check(DocumentFormFieldFormatSchema, 'date')).toBe(true);
    expect(Value.Check(DocumentFormFieldFormatSchema, 'number')).toBe(false);

    expect(
      Value.Check(DocumentFormFieldBindingSchema, {
        template: '{{action.name}}',
        format: undefined,
        valueMap: { RR: 'Revise and Resubmit' },
      })
    ).toBe(true);
    expect(
      Value.Check(DocumentFormFieldBindingSchema, {
        template: '{{date}}',
        format: 'date',
      })
    ).toBe(true);
    expect(Value.Check(DocumentFormFieldBindingSchema, { template: '' })).toBe(false);
    expect(
      Value.Check(DocumentFormFieldBindingSchema, {
        template: '{{action.name}}',
        valueMap: {},
      })
    ).toBe(false);
    expect(
      Value.Check(DocumentFormFieldBindingSchema, {
        template: '{{action.name}}',
        extraProp: true,
      })
    ).toBe(false);

    expect(
      Value.Check(DocumentFormSchemaSchema, {
        fields: {
          'Submittal Response': {
            template: '{{action.name}}',
            valueMap: { RR: 'Revise and Resubmit' },
          },
        },
      })
    ).toBe(true);
    expect(Value.Check(DocumentFormSchemaSchema, { fields: {} })).toBe(false);
    expect(
      Value.Check(DocumentFormSchemaSchema, {
        fields: { Date: { template: '{{date}}' } },
        extra: 1,
      })
    ).toBe(false);

    expect(
      Value.Check(FormExtractTargetSchema, {
        id: 'file-1',
        mimeType: 'application/pdf',
      })
    ).toBe(true);
    expect(Value.Check(FormExtractTargetSchema, { id: '', mimeType: 'application/pdf' })).toBe(false);
    expect(
      Value.Check(FormExtractTargetSchema, { id: 'file-1', mimeType: 'application/pdf', extra: true })
    ).toBe(false);

    expect(Value.Check(FormFieldValueSchema, 'NET')).toBe(true);
    expect(Value.Check(FormFieldValueSchema, true)).toBe(true);
    expect(Value.Check(FormFieldValueSchema, ['A', 'B'])).toBe(true);
    expect(Value.Check(FormFieldValueSchema, 123)).toBe(false);

    expect(
      Value.Check(FormExtractOutcomeSchema, {
        status: 'ok',
        widgetCount: 0,
        fields: {},
        ambiguousFields: undefined,
      })
    ).toBe(true);
    expect(
      Value.Check(FormExtractOutcomeSchema, {
        status: 'ok',
        widgetCount: 2,
        fields: { 'Submittal Response': 'No Exceptions Taken', Flag: false },
        ambiguousFields: ['Submittal Response'],
      })
    ).toBe(true);
    expect(Value.Check(FormExtractOutcomeSchema, { status: 'encrypted' })).toBe(true);
    expect(Value.Check(FormExtractOutcomeSchema, { status: 'corrupted' })).toBe(true);
    expect(Value.Check(FormExtractOutcomeSchema, { status: 'file_too_large' })).toBe(true);
    expect(Value.Check(FormExtractOutcomeSchema, { status: 'source_error' })).toBe(true);
    expect(
      Value.Check(FormExtractOutcomeSchema, {
        status: 'ok',
        widgetCount: -1,
        fields: {},
      })
    ).toBe(false);
    expect(Value.Check(FormExtractOutcomeSchema, { status: 'encrypted', extra: 1 })).toBe(false);

    expect(Value.Check(FormTemplateTokenSchema, { fieldKey: 'action', property: 'name' })).toBe(true);
    expect(Value.Check(FormTemplateTokenSchema, { fieldKey: 'date', property: undefined })).toBe(true);
    expect(
      Value.Check(ParsedFormTemplateSchema, {
        tokens: [{ fieldKey: 'action', property: 'name' }],
        literals: ['', ''],
      })
    ).toBe(true);
    expect(Value.Check(ParsedFormTemplateSchema, { tokens: [], literals: [''] })).toBe(false);

    expect(
      Value.Check(MustacheTemplateTokenSchema, {
        original: 'a.b.c',
        parts: ['a', 'b', 'c'],
      })
    ).toBe(true);
    expect(
      Value.Check(ParsedMustacheTemplateSchema, {
        tokens: [],
        literals: ['static'],
      })
    ).toBe(true);
  });

  it('validates ParseTargetDocumentSchema TypeBox DTOs', () => {
    expect(
      Value.Check(ParseTargetDocumentFieldSchema, {
        key: 'contact',
        name: 'Contact',
        type: 'string',
        minLength: 1,
        pattern: '^.*$',
        options: {
          source: 'contacts',
          key: 'code',
          name: 'title',
          allowUserInput: true,
        },
      })
    ).toBe(true);

    expect(
      Value.Check(ParseTargetDocumentFieldSchema, {
        key: 'contact',
        unknownProp: 'rejected',
      })
    ).toBe(false);

    expect(
      Value.Check(ParseTargetCalculatedFieldSchema, {
        key: 'fileName',
        name: 'File Name',
      })
    ).toBe(true);

    expect(
      Value.Check(ParseTargetDocumentOptionTupleSchema, {
        code: '071200',
        title: 'Waterproofing',
        aliases: ['wp'],
      })
    ).toBe(true);

    expect(
      Value.Check(ParseTargetDocumentSchemaSchema, {
        fields: [{ key: 'date' }],
        calculatedFields: [{ key: 'fileName' }],
        options: {
          contacts: [{ key: 'PMG', name: 'Pavarini', aliases: ['@pavarini.com'] }],
        },
      })
    ).toBe(true);
  });
});
