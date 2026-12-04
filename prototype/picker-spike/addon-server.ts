import Fastify from 'fastify';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

const PICKER_BASE_URL = 'https://inc-io-docs-picker-dev-137115190443.us-east4.run.app/';
const STAGING_FOLDER_NAME = 'INC-IO-Picker-Spike-PROTOTYPE';
const HANDOFF_FILENAME = 'picker-handoff.json';
const PORT = Number(process.env.PORT ?? 8080);

interface DecodedUserToken {
  email?: string;
  sub?: string;
}

interface HandoffDoc {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes?: string | number | null;
  hasSizeBytes?: boolean;
}

interface HandoffPayload {
  timestamp?: string;
  host?: string;
  nonce?: string | null;
  scope?: string;
  stagingFolderId?: string;
  docs?: HandoffDoc[];
}

function decodeJwtPayload(token: unknown): DecodedUserToken {
  if (typeof token !== 'string' || !token.includes('.')) {
    return {};
  }
  try {
    const parts = token.split('.');
    if (parts.length < 2 || !parts[1]) {
      return {};
    }
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(base64, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as Record<string, unknown>;
    return {
      email: typeof parsed['email'] === 'string' ? parsed['email'] : undefined,
      sub: typeof parsed['sub'] === 'string' ? parsed['sub'] : undefined,
    };
  } catch {
    return {};
  }
}

async function driveJson<T>(url: string, accessToken: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Drive API ${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

async function findStagingFolderId(accessToken: string): Promise<string | null> {
  const q = `name='${STAGING_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
  const res = await driveJson<{ files?: Array<{ id: string; name: string }> }>(url, accessToken);
  return res.files?.[0]?.id ?? null;
}

async function findHandoffFileId(accessToken: string, folderId: string): Promise<string | null> {
  const q = `name='${HANDOFF_FILENAME}' and '${folderId}' in parents and trashed=false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
  const res = await driveJson<{ files?: Array<{ id: string; name: string }> }>(url, accessToken);
  return res.files?.[0]?.id ?? null;
}

async function readHandoffFromDrive(accessToken: string): Promise<{
  status: string;
  handoff?: HandoffPayload;
  fileId?: string;
}> {
  const folderId = await findStagingFolderId(accessToken);
  if (!folderId) {
    return { status: 'No staging folder found yet.' };
  }
  const fileId = await findHandoffFileId(accessToken, folderId);
  if (!fileId) {
    return { status: 'Staging folder exists, but no handoff file found yet.' };
  }
  const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const handoff = await driveJson<HandoffPayload>(mediaUrl, accessToken);
  return { status: 'Handoff file loaded from Drive.', handoff, fileId };
}

async function trashHandoffInDrive(accessToken: string): Promise<string> {
  const folderId = await findStagingFolderId(accessToken);
  if (!folderId) {
    return 'No staging folder found; nothing to clear.';
  }
  const fileId = await findHandoffFileId(accessToken, folderId);
  if (!fileId) {
    return 'No handoff file found; nothing to clear.';
  }
  await driveJson(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, accessToken, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
  return `Trashed handoff file (${fileId}).`;
}

function getPublicBaseUrl(headers: Record<string, string | string[] | undefined>): string {
  if (process.env.SPIKE_BASE_URL) {
    return process.env.SPIKE_BASE_URL.replace(/\/+$/, '');
  }
  const protoHeader = headers['x-forwarded-proto'];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader ?? 'https';
  const hostHeader = headers['x-forwarded-host'] ?? headers['host'];
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader ?? `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function buildSpikeCard(params: {
  triggerName: string;
  hostApp: string;
  loginHint: string;
  publicBaseUrl: string;
  handoffState: { status: string; handoff?: HandoffPayload; fileId?: string; error?: string };
}) {
  const nowUtc = new Date().toISOString();
  const nonce = crypto.randomBytes(4).toString('hex');

  const pickerUrl = new URL(PICKER_BASE_URL);
  if (params.loginHint) {
    pickerUrl.searchParams.set('login_hint', params.loginHint);
  }
  pickerUrl.searchParams.set('host', params.hostApp);
  pickerUrl.searchParams.set('nonce', nonce);

  const handoffWidgets: Array<Record<string, unknown>> = [];
  if (params.handoffState.error) {
    handoffWidgets.push({
      textParagraph: {
        text: `<b>Drive Read Error:</b> ${params.handoffState.error}`,
      },
    });
  } else if (!params.handoffState.handoff) {
    handoffWidgets.push({
      textParagraph: {
        text: params.handoffState.status,
      },
    });
  } else {
    const h = params.handoffState.handoff;
    const docs = h.docs ?? [];
    const docLines =
      docs.length > 0
        ? docs
            .map(
              (d, i) =>
                `${i + 1}. <b>${d.name}</b><br/>ID: <code>${d.id}</code><br/>MIME: <code>${d.mimeType}</code> | sizeBytes: ${d.hasSizeBytes ? String(d.sizeBytes) : 'omitted'}`
            )
            .join('<br/><br/>')
        : '(no docs in payload)';

    handoffWidgets.push({
      textParagraph: {
        text:
          `<b>Handoff Timestamp:</b> ${h.timestamp ?? 'n/a'}<br/>` +
          `<b>Host:</b> ${h.host ?? 'n/a'} | <b>Nonce:</b> ${h.nonce ?? 'n/a'}<br/>` +
          `<b>Scope:</b> <code>${h.scope ?? 'n/a'}</code><br/>` +
          `<b>Items (${docs.length}):</b><br/>${docLines}`,
      },
    });
  }

  return {
    header: {
      title: 'Picker Feasibility Spike',
      subtitle: `${params.hostApp} • ${params.triggerName}`,
    },
    sections: [
      {
        header: 'Trigger & Context',
        widgets: [
          {
            textParagraph: {
              text:
                `<b>Trigger:</b> ${params.triggerName}<br/>` +
                `<b>Server UTC:</b> ${nowUtc}<br/>` +
                `<b>hostApp:</b> ${params.hostApp}<br/>` +
                `<b>login_hint:</b> ${params.loginHint || '(none)'}`,
            },
          },
          {
            buttonList: {
              buttons: [
                {
                  text: 'Open Google Picker (Overlay)',
                  onClick: {
                    openLink: {
                      url: pickerUrl.toString(),
                      openAs: 'OVERLAY',
                      onClose: 'RELOAD',
                    },
                  },
                },
                {
                  text: 'Clear Handoff File',
                  onClick: {
                    action: {
                      function: `${params.publicBaseUrl}/workspace/action`,
                    },
                  },
                },
              ],
            },
          },
        ],
      },
      {
        header: 'Drive Handoff Status',
        widgets: handoffWidgets,
      },
    ],
  };
}

const server = Fastify({ logger: true });

async function handleTrigger(
  triggerName: string,
  body: Record<string, unknown>,
  headers: Record<string, string | string[] | undefined>,
  mode: 'push' | 'update'
) {
  const common = (body['commonEventObject'] as Record<string, unknown> | undefined) ?? {};
  const auth = (body['authorizationEventObject'] as Record<string, unknown> | undefined) ?? {};
  const hostApp = typeof common['hostApp'] === 'string' ? common['hostApp'] : 'UNKNOWN';
  const userOAuthToken = typeof auth['userOAuthToken'] === 'string' ? auth['userOAuthToken'] : undefined;
  const decoded = decodeJwtPayload(auth['userIdToken']);
  const loginHint = decoded.email ?? decoded.sub ?? '';
  const publicBaseUrl = getPublicBaseUrl(headers);

  console.log(`[SPIKE] ${triggerName} | hostApp=${hostApp} | loginHint=${loginHint || '(none)'}`);

  let handoffState: { status: string; handoff?: HandoffPayload; fileId?: string; error?: string };
  if (!userOAuthToken) {
    handoffState = { status: 'No userOAuthToken in event payload (expected in local curl smoke test).' };
  } else {
    try {
      if (mode === 'update') {
        const clearMsg = await trashHandoffInDrive(userOAuthToken);
        handoffState = { status: clearMsg };
      } else {
        handoffState = await readHandoffFromDrive(userOAuthToken);
      }
    } catch (err) {
      handoffState = {
        status: 'Drive error',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const card = buildSpikeCard({
    triggerName,
    hostApp,
    loginHint,
    publicBaseUrl,
    handoffState,
  });

  return {
    action: {
      navigations: [mode === 'update' ? { updateCard: card } : { pushCard: card }],
    },
  };
}

server.post('/workspace/homepage', async (request) => {
  const body = (request.body as Record<string, unknown> | undefined) ?? {};
  return handleTrigger('/workspace/homepage', body, request.headers, 'push');
});

server.post('/workspace/drive-items-selected', async (request) => {
  const body = (request.body as Record<string, unknown> | undefined) ?? {};
  return handleTrigger('/workspace/drive-items-selected', body, request.headers, 'push');
});

server.post('/workspace/gmail-contextual', async (request) => {
  const body = (request.body as Record<string, unknown> | undefined) ?? {};
  return handleTrigger('/workspace/gmail-contextual', body, request.headers, 'push');
});

server.post('/workspace/action', async (request) => {
  const body = (request.body as Record<string, unknown> | undefined) ?? {};
  return handleTrigger('/workspace/action (clear)', body, request.headers, 'update');
});

server.get('/', async (_request, reply) => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  return reply.type('text/html; charset=utf-8').send(html);
});

server.get('/config.js', async (_request, reply) => {
  const configPath = path.join(__dirname, 'config.js');
  if (!fs.existsSync(configPath)) {
    return reply.code(404).send('// config.js not generated');
  }
  const js = fs.readFileSync(configPath, 'utf8');
  return reply.type('application/javascript; charset=utf-8').send(js);
});

server.listen({ port: PORT, host: '0.0.0.0' }).then(() => {
  console.log(`[SPIKE] Local Add-on spike server listening on http://0.0.0.0:${PORT}`);
});
