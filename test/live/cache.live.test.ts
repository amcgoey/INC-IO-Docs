import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  LiveTestHarness,
  type LiveAppWiring,
} from './live-test-harness';
import {
  TEST_FOLDER_ID,
  provisionDocumentLogScratchSpace,
  sampleFixture,
  uploadDummyPdf,
} from './document-log-live-setup';

const SYNTHETIC_PRINCIPAL_KEY = 'live-cache-test:synthetic-principal';

describe.skipIf(!TEST_FOLDER_ID)(
  'Live API Cache Verification (Drive + Sheets Warm Hit, Refresh Bypass, WRITE_LOG Invalidation)',
  () => {
    const cleanupTracker = LiveTestHarness.cleanup.createCleanupTracker();
    let wiring: LiveAppWiring | undefined;

    let spaceFolderId: string;
    let space: { id: string; typeId: string; name: string; abstractStorageId: string };
    let copiedSpreadsheetId: string;
    let adminFolderId: string | undefined;
    let archFile: { id: string; name: string };

    const requireWiring = (): LiveAppWiring => {
      if (!wiring) {
        throw new Error('LiveAppWiring is not initialized.');
      }
      return wiring;
    };

    beforeAll(async () => {
      if (!TEST_FOLDER_ID) {
        throw new Error('DOCUMENT_LOG_TEST_FOLDER_ID is required for live cache verification.');
      }

      wiring = await LiveTestHarness.app.createWiring({ cacheEnabled: true });

      const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const provisioned = await provisionDocumentLogScratchSpace({
        wiring,
        spaceName: `Harborview Cache Live ${runId}`,
        spaceId: `live-cache-space-${runId}`,
        tracker: cleanupTracker,
      });
      spaceFolderId = provisioned.spaceFolderId;
      space = provisioned.space;
      copiedSpreadsheetId = provisioned.spreadsheetId;
      adminFolderId = provisioned.adminFolderId;

      const [constructionFolder, uploadedFile] = await Promise.all([
        wiring.driveClient.findOrCreateFolder(spaceFolderId, '6 Construction'),
        uploadDummyPdf({
          driveClient: wiring.driveClient,
          targetFolderId: spaceFolderId,
          fileName: `Live_Cache_${runId}.pdf`,
          textContent: 'Live Cache Verification Submittal',
          tracker: cleanupTracker,
        }),
      ]);
      cleanupTracker.trackFolder(constructionFolder.id, spaceFolderId);
      archFile = uploadedFile;

      const target = LiveTestHarness.sheets.buildPositiveTableTarget(
        copiedSpreadsheetId,
        sampleFixture.submittalArch
      );
      await LiveTestHarness.sheets.ensureClearedPositiveTable(
        wiring.sheetsApi,
        target,
        LiveTestHarness.clients.DEFAULT_LIVE_RETRY_OPTIONS
      );

      // Reset tracker after fixture provisioning so the test-body budget measures only cache-cycle calls.
      wiring.apiTracker.reset();
    }, 90_000);

    afterAll(async () => {
      const counts = wiring?.apiTracker.getCounts();
      if (counts) {
        console.info(
          `[test:live:cache] Sheets reads=${counts.sheets.reads}, writes=${counts.sheets.writes}, Drive reads=${counts.drive.reads}, writes=${counts.drive.writes}`,
          counts.sheets.byMethod
        );
      }
      await LiveTestHarness.cleanup.cleanupScratchSpace({
        driveClient: wiring?.driveClient,
        spaceFolderId,
        adminFolderId,
        tracker: cleanupTracker,
      });
      if (counts) {
        expect(counts.sheets.reads).toBeLessThanOrEqual(15);
      }
    }, 90_000);

    it('verifies warm Drive + Sheets 0-read turn 2, Refresh bypass, and WRITE_LOG invalidation within <= 15 Sheets reads', async () => {
      const liveWiring = requireWiring();

      // Turn 1 (Cold): resolve DocumentLog (Drive) and fetch option tables (Sheets)
      const turn1Ctx = {
        principalKey: SYNTHETIC_PRINCIPAL_KEY,
        selectedLogId: copiedSpreadsheetId,
      };
      const turn1 = await liveWiring.apiTracker.measure(async () => {
        const resolved = await liveWiring.logWiring.getPerRequestService(turn1Ctx).resolveLog(space);
        const options = await liveWiring.lookupOptionsWiring
          .createOptionsFetcher(turn1Ctx)
          .fetchOptions([{ sourceKey: 'actions' }, { sourceKey: 'contacts' }], {
            documentTypeKey: 'submittal-arch',
            spaceId: space.id,
            selectedLogId: copiedSpreadsheetId,
          });
        return { resolved, options };
      });
      expect(turn1.result.resolved.status).toBe('resolved');
      expect(turn1.result.options.actions.status).toBe('ready');
      expect(turn1.counts.drive.reads).toBeGreaterThan(0);
      expect(turn1.counts.sheets.reads).toBeGreaterThan(0);

      // Turn 2 (Warm): same synthetic principalKey with no userOAuthToken -> 0 Drive & 0 Sheets reads
      const turn2Ctx = {
        principalKey: SYNTHETIC_PRINCIPAL_KEY,
        selectedLogId: copiedSpreadsheetId,
      };
      const turn2 = await liveWiring.apiTracker.measure(async () => {
        const resolved = await liveWiring.logWiring.getPerRequestService(turn2Ctx).resolveLog(space);
        const options = await liveWiring.lookupOptionsWiring
          .createOptionsFetcher(turn2Ctx)
          .fetchOptions([{ sourceKey: 'actions' }, { sourceKey: 'contacts' }], {
            documentTypeKey: 'submittal-arch',
            spaceId: space.id,
            selectedLogId: copiedSpreadsheetId,
          });
        return { resolved, options };
      });
      expect(turn2.result.resolved.status).toBe('resolved');
      expect(turn2.result.options.actions.status).toBe('ready');
      expect(turn2.counts.drive.reads).toBe(0);
      expect(turn2.counts.sheets.reads).toBe(0);

      // Turn 3 (Refresh bypass): actionName: 'refresh' forces live Drive + Sheets reads
      const refreshCtx = {
        principalKey: SYNTHETIC_PRINCIPAL_KEY,
        selectedLogId: copiedSpreadsheetId,
        actionName: 'refresh',
      };
      const refreshTurn = await liveWiring.apiTracker.measure(async () => {
        const resolved = await liveWiring.logWiring
          .getPerRequestService(refreshCtx)
          .resolveLog(space);
        const options = await liveWiring.lookupOptionsWiring
          .createOptionsFetcher(refreshCtx)
          .fetchOptions([{ sourceKey: 'actions' }, { sourceKey: 'contacts' }], {
            documentTypeKey: 'submittal-arch',
            spaceId: space.id,
            selectedLogId: copiedSpreadsheetId,
          });
        return { resolved, options };
      });
      expect(refreshTurn.result.resolved.status).toBe('resolved');
      expect(refreshTurn.result.options.actions.status).toBe('ready');
      expect(refreshTurn.counts.drive.reads).toBeGreaterThan(0);
      expect(refreshTurn.counts.sheets.reads).toBeGreaterThan(0);

      // Turn 4 (WRITE_LOG mutation): writes a row and invalidates log:<spreadsheetId> cache tags
      const writeCtx = {
        principalKey: SYNTHETIC_PRINCIPAL_KEY,
        selectedLogId: copiedSpreadsheetId,
        sourceFiles: [{ id: archFile.id, name: archFile.name, mimeType: 'application/pdf', origin: 'drive' as const }],
      };
      const service = await liveWiring.documentServiceFactory(writeCtx);
      const writeTurn = await liveWiring.apiTracker.measure(() =>
        service.processDocument(
          {
            type: 'submittal-arch',
            space,
            sourceFiles: [{ id: archFile.id, name: archFile.name, mimeType: 'application/pdf', origin: 'drive' as const }],
            data: {
              status: 'Closed',
              section: '033000',
              number: '001',
              revision: '0',
              title: 'Live Cache Verification Submittal',
              date: '260115',
              contact: 'INC',
              action: 'NET',
              notes: '',
            },
          },
          'onSubmit'
        )
      );
      expect(writeTurn.result.success).toBe(true);
      if (writeTurn.result.success) {
        expect(writeTurn.result.activities.map((a) => a.type)).toEqual(['MOVE_FILE', 'WRITE_LOG']);
      }
      expect(writeTurn.counts.sheets.writes).toBe(1);

      // Turn 5 (Post-WRITE_LOG read): normal read re-fetches Sheets because WRITE_LOG invalidated cache
      const postWriteCtx = {
        principalKey: SYNTHETIC_PRINCIPAL_KEY,
        selectedLogId: copiedSpreadsheetId,
      };
      const postWriteTurn = await liveWiring.apiTracker.measure(() =>
        liveWiring.lookupOptionsWiring
          .createOptionsFetcher(postWriteCtx)
          .fetchOptions([{ sourceKey: 'actions' }, { sourceKey: 'contacts' }], {
            documentTypeKey: 'submittal-arch',
            spaceId: space.id,
            selectedLogId: copiedSpreadsheetId,
          })
      );
      expect(postWriteTurn.result.actions.status).toBe('ready');
      expect(postWriteTurn.counts.sheets.reads).toBeGreaterThan(0);

      const totalCounts = liveWiring.apiTracker.getCounts();
      expect(totalCounts.sheets.reads).toBeLessThanOrEqual(15);
    });
  }
);
