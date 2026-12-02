import type { GoogleGmailClient } from '../../../infrastructure/gmail/gmail-client';
import type {
  GmailMessageDetails,
  GmailThreadDetails,
} from '../../../infrastructure/gmail/types';
import type {
  GmailLabelMapPort,
  UiProcessGmailMessageDescriptor,
  UiProcessGmailPort,
} from '../ports';

function mapGmailMessageToDescriptor(
  msg: GmailMessageDetails,
  fallbackId: string
): UiProcessGmailMessageDescriptor {
  return {
    id: (msg.id && typeof msg.id === 'string' && msg.id.trim().length > 0)
      ? msg.id
      : (typeof msg.messageId === 'string' ? msg.messageId : fallbackId),
    ...(msg.threadId !== undefined ? { threadId: msg.threadId } : {}),
    ...(msg.subject !== undefined ? { subject: msg.subject } : {}),
    ...(msg.from !== undefined ? { from: msg.from } : {}),
    ...(msg.to !== undefined ? { to: msg.to } : {}),
    ...(msg.cc !== undefined ? { cc: msg.cc } : {}),
    ...(msg.date !== undefined ? { date: msg.date } : {}),
    ...(msg.plainTextBody !== undefined ? { plainTextBody: msg.plainTextBody } : {}),
    ...(msg.htmlBody !== undefined ? { htmlBody: msg.htmlBody } : {}),
    ...(msg.labels !== undefined ? { labels: msg.labels } : {}),
    attachments: (msg.attachments ?? []).map((att) => ({
      id: (att.partId && att.partId.trim().length > 0)
        ? att.partId.trim()
        : att.attachmentId,
      ...(att.partId !== undefined ? { partId: att.partId } : {}),
      ...(att.attachmentId !== undefined ? { attachmentId: att.attachmentId } : {}),
      title: att.filename,
      mimeType: att.mimeType,
    })),
  };
}

export function createGmailPortForToken(
  gmailClient: GoogleGmailClient,
  token?: string,
  labelMapPort?: GmailLabelMapPort
): UiProcessGmailPort {
  const resolveLabelMap = labelMapPort
    ? () => labelMapPort.getLabelMap(token)
    : undefined;

  return {
    getMessageAttachments: async (messageId: string, accessToken?: string) => {
      const msg = await gmailClient.getMessage(messageId, {
        auth: accessToken ?? token,
        resolveLabelMap: async () => ({}),
      });
      return (msg.attachments ?? []).map((att) => ({
        id: (att.partId && att.partId.trim().length > 0) ? att.partId.trim() : att.attachmentId,
        partId: att.partId,
        attachmentId: att.attachmentId,
        title: att.filename,
        mimeType: att.mimeType,
      }));
    },
    getThreadMessages: async (threadId: string, opts?: { skipCache?: boolean }) => {
      const clientWithThread = gmailClient as {
        getThread?: (
          threadId: string,
          options?: {
            auth?: string;
            skipCache?: boolean;
            resolveLabelMap?: () => Promise<Readonly<Record<string, string>>>;
          }
        ) => Promise<GmailThreadDetails>;
      };
      if (typeof clientWithThread.getThread === 'function') {
        try {
          const details = await clientWithThread.getThread(threadId, {
            ...(token !== undefined ? { auth: token } : {}),
            ...(opts?.skipCache !== undefined ? { skipCache: opts.skipCache } : {}),
            ...(resolveLabelMap !== undefined ? { resolveLabelMap } : {}),
          });
          return (details?.messages ?? []).map((msg: GmailMessageDetails) =>
            mapGmailMessageToDescriptor(msg, threadId)
          );
        } catch {
          return [];
        }
      }
      return [];
    },
    getMessageDetails: async (messageId: string, opts?: { skipCache?: boolean }) => {
      const msg = await gmailClient.getMessage(messageId, {
        auth: token,
        skipCache: opts?.skipCache,
        ...(resolveLabelMap !== undefined ? { resolveLabelMap } : {}),
      });
      return mapGmailMessageToDescriptor(msg, messageId);
    },
  };
}
