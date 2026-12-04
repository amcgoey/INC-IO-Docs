import http from 'node:http';
import crypto from 'node:crypto';

const PICKER_BASE_URL = 'https://inc-io-docs-picker-dev-137115190443.us-east4.run.app/';
const STAGING_FOLDER_NAME = 'INC-IO-Picker-Spike-PROTOTYPE';
const HANDOFF_FILENAME = 'picker-handoff.json';
const PORT = Number(process.env.PORT ?? 8080);

function decodeJwtPayload(token) {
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
    const parsed = JSON.parse(json);
    return {
      email: typeof parsed.email === 'string' ? parsed.email : undefined,
      sub: typeof parsed.sub === 'string' ? parsed.sub : undefined,
    };
  } catch {
    return {};
  }
}

async function driveJson(url, accessToken, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Drive API ${res.status}: ${text}`);
  }
  return res.json();
}

async function findStagingFolderId(accessToken) {
  const q = `name='${STAGING_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
  const res = await driveJson(url, accessToken);
  return res.files?.[0]?.id ?? null;
}

async function findHandoffFileId(accessToken, folderId) {
  const q = `name='${HANDOFF_FILENAME}' and '${folderId}' in parents and trashed=false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
  const res = await driveJson(url, accessToken);
  return res.files?.[0]?.id ?? null;
}

async function readHandoffFromDrive(accessToken) {
  const folderId = await findStagingFolderId(accessToken);
  if (!folderId) {
    return { status: 'No staging folder found yet.' };
  }
  const fileId = await findHandoffFileId(accessToken, folderId);
  if (!fileId) {
    return { status: 'Staging folder exists, but no handoff file found yet.' };
  }
  const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const handoff = await driveJson(mediaUrl, accessToken);
  return { status: 'Handoff file loaded from Drive.', handoff, fileId };
}

async function trashHandoffInDrive(accessToken) {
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

function getPublicBaseUrl(headers) {
  if (process.env.SPIKE_BASE_URL) {
    return process.env.SPIKE_BASE_URL.replace(/\/+$/, '');
  }
  const protoHeader = headers['x-forwarded-proto'];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : (protoHeader ?? 'https');
  const hostHeader = headers['x-forwarded-host'] ?? headers['host'];
  const host = Array.isArray(hostHeader) ? hostHeader[0] : (hostHeader ?? `localhost:${PORT}`);
  return `${proto}://${host}`;
}

function buildSpikeCard({ triggerName, hostApp, loginHint, publicBaseUrl, handoffState }) {
  const nowUtc = new Date().toISOString();
  const nonce = crypto.randomBytes(4).toString('hex');

  const pickerUrl = new URL(PICKER_BASE_URL);
  if (loginHint) {
    pickerUrl.searchParams.set('login_hint', loginHint);
  }
  pickerUrl.searchParams.set('host', hostApp);
  pickerUrl.searchParams.set('nonce', nonce);

  const handoffWidgets = [];
  if (handoffState.error) {
    handoffWidgets.push({
      textParagraph: {
        text: `<b>Drive Read Error:</b> ${handoffState.error}`,
      },
    });
  } else if (!handoffState.handoff) {
    handoffWidgets.push({
      textParagraph: {
        text: handoffState.status,
      },
    });
  } else {
    const h = handoffState.handoff;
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
      subtitle: `${hostApp} • ${triggerName}`,
    },
    sections: [
      {
        header: 'Trigger & Context',
        widgets: [
          {
            textParagraph: {
              text:
                `<b>Trigger:</b> ${triggerName}<br/>` +
                `<b>Server UTC:</b> ${nowUtc}<br/>` +
                `<b>hostApp:</b> ${hostApp}<br/>` +
                `<b>login_hint:</b> ${loginHint || '(none)'}`,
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
                      function: `${publicBaseUrl}/workspace/action`,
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

async function handleTrigger(triggerName, body, headers, mode) {
  const common = body?.commonEventObject ?? {};
  const auth = body?.authorizationEventObject ?? {};
  const hostApp = typeof common.hostApp === 'string' ? common.hostApp : 'UNKNOWN';
  const userOAuthToken = typeof auth.userOAuthToken === 'string' ? auth.userOAuthToken : undefined;
  const decoded = decodeJwtPayload(auth.userIdToken);
  const loginHint = decoded.email ?? decoded.sub ?? '';
  const publicBaseUrl = getPublicBaseUrl(headers);

  console.log(`[SPIKE] ${triggerName} | hostApp=${hostApp} | loginHint=${loginHint || '(none)'}`);

  let handoffState;
  if (!userOAuthToken) {
    handoffState = { status: 'No userOAuthToken in event payload (expected in curl smoke test).' };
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0];

  if (req.method === 'GET' && urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'POST') {
    let mode = 'push';
    if (urlPath === '/workspace/action') {
      mode = 'update';
    } else if (
      urlPath !== '/workspace/homepage' &&
      urlPath !== '/workspace/drive-items-selected' &&
      urlPath !== '/workspace/gmail-contextual'
    ) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    try {
      const body = await readJsonBody(req);
      const responseObj = await handleTrigger(urlPath, body, req.headers, mode);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responseObj));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not Found' }));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[SPIKE] Cloud Run Add-on spike server listening on 0.0.0.0:${PORT}`);
});
