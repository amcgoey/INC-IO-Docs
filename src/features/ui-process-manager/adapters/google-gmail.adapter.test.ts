import { describe, it, expect, vi } from 'vitest';
import type { GoogleGmailClient } from '../../../infrastructure/gmail/gmail-client';
import type { GmailLabelMapPort } from '../ports';
import { createGmailPortForToken } from './google-gmail.adapter';

describe('createGmailPortForToken', () => {
  it('passes lazy resolveLabelMap to getThread and getMessage when labelMapPort is provided', async () => {
    const getThread = vi.fn().mockImplementation(async (_threadId, opts) => {
      const map = await opts?.resolveLabelMap?.();
      return {
        id: 'th-1',
        messages: [
          {
            id: 'msg-1',
            threadId: 'th-1',
            attachments: [],
            labels: [map?.Label_1 ?? 'Label_1'],
          },
        ],
      };
    });
    const getMessage = vi.fn().mockImplementation(async (_messageId, opts) => {
      const map = await opts?.resolveLabelMap?.();
      return {
        id: 'msg-1',
        threadId: 'th-1',
        attachments: [],
        labels: [map?.Label_1 ?? 'Label_1'],
      };
    });
    const mockGmailClient = { getThread, getMessage } as unknown as GoogleGmailClient;
    const labelMapPort: GmailLabelMapPort = {
      getLabelMap: vi.fn().mockResolvedValue({ Label_1: 'Projects/Alpha' }),
    };

    const port = createGmailPortForToken(mockGmailClient, 'tok-1', labelMapPort);
    const threadMsgs = await port.getThreadMessages!('th-1');
    const msg = await port.getMessageDetails!('msg-1');

    expect(labelMapPort.getLabelMap).toHaveBeenCalledTimes(2);
    expect(labelMapPort.getLabelMap).toHaveBeenCalledWith('tok-1');
    expect(threadMsgs[0]?.labels).toEqual(['Projects/Alpha']);
    expect(msg.labels).toEqual(['Projects/Alpha']);
  });

  it('skips label resolution in getMessageAttachments', async () => {
    const getMessage = vi.fn().mockImplementation(async (_messageId, opts) => {
      const map = await opts?.resolveLabelMap?.();
      expect(map).toEqual({});
      return {
        id: 'msg-att',
        attachments: [
          {
            partId: '1',
            attachmentId: 'att-1',
            filename: 'submittal.pdf',
            mimeType: 'application/pdf',
            size: 123,
          },
        ],
      };
    });
    const mockGmailClient = { getMessage } as unknown as GoogleGmailClient;
    const labelMapPort: GmailLabelMapPort = {
      getLabelMap: vi.fn(),
    };

    const port = createGmailPortForToken(mockGmailClient, 'tok-att', labelMapPort);
    const attachments = await port.getMessageAttachments('msg-att');

    expect(labelMapPort.getLabelMap).not.toHaveBeenCalled();
    expect(attachments).toEqual([
      {
        id: '1',
        partId: '1',
        attachmentId: 'att-1',
        title: 'submittal.pdf',
        mimeType: 'application/pdf',
      },
    ]);
  });
});
