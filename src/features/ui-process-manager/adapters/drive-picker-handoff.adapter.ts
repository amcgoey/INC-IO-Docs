import { Type } from '@sinclair/typebox';
import type { GoogleDriveClient } from '../../../infrastructure/drive/drive-client';
import { compileValidator } from '../../../infrastructure/validation/json-schema';
import { PICKER_HANDOFF_LOAD_WARNING, PickedFileEntrySchema } from '../domain';
import type { PickerHandoffConsumeResult, PickerHandoffPort } from '../ports';

const PICKER_HANDOFF_TTL_MS = 120_000;

const DriveHandoffPayloadSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    createdAt: Type.String({ minLength: 1 }),
    contextKey: Type.String({ minLength: 1 }),
    files: Type.Array(PickedFileEntrySchema),
  },
  { additionalProperties: false }
);

const handoffPayloadValidator = compileValidator(DriveHandoffPayloadSchema);

export interface DrivePickerHandoffAdapterOptions {
  driveClient: GoogleDriveClient;
  env: 'dev' | 'prod';
}

/**
 * Consumes Spec 1 `schemaVersion: 1` Drive Picker handoff files directly via
 * per-request `GoogleDriveClient` (bypassing `Live API Cache`).
 */
export class DrivePickerHandoffAdapter implements PickerHandoffPort {
  private readonly driveClient: GoogleDriveClient;
  private readonly env: 'dev' | 'prod';

  constructor(options: DrivePickerHandoffAdapterOptions) {
    this.driveClient = options.driveClient;
    this.env = options.env;
  }

  private async safeTrash(fileId: string): Promise<void> {
    try {
      await this.driveClient.trash(fileId);
    } catch (error) {
      console.warn(`Failed to trash picker handoff file "${fileId}":`, error);
    }
  }

  async consumeHandoff(params: {
    contextKey: string;
    nowMs?: number | undefined;
  }): Promise<PickerHandoffConsumeResult> {
    const nowMs = params.nowMs ?? Date.now();
    try {
      const candidates = await this.driveClient.listHandoffFiles(this.env);
      let matched: PickerHandoffConsumeResult | undefined;
      let sawWarning = false;

      for (const file of candidates) {
        const createdTimeMs = file.createdTime ? Date.parse(file.createdTime) : NaN;
        if (Number.isNaN(createdTimeMs) || nowMs - createdTimeMs > PICKER_HANDOFF_TTL_MS) {
          await this.safeTrash(file.id);
          continue;
        }

        let parsed: unknown;
        try {
          const bytes = await this.driveClient.downloadFileMedia(file.id, {
            ...(file.size !== undefined ? { knownSize: file.size } : {}),
          });
          const text = new TextDecoder('utf-8').decode(bytes);
          parsed = JSON.parse(text);
        } catch (error) {
          console.warn(`Failed to read picker handoff file "${file.id}":`, error);
          await this.safeTrash(file.id);
          if (!matched) {
            sawWarning = true;
          }
          continue;
        }

        if (
          !handoffPayloadValidator.check(parsed) ||
          Number.isNaN(Date.parse(parsed.createdAt))
        ) {
          await this.safeTrash(file.id);
          if (!matched) {
            sawWarning = true;
          }
          continue;
        }

        if (parsed.contextKey !== params.contextKey) {
          continue;
        }

        await this.safeTrash(file.id);
        if (!matched) {
          matched = {
            files: parsed.files,
            consumedHandoffId: file.id,
          };
        }
      }

      if (matched) {
        return matched;
      }
      if (sawWarning) {
        return { warning: PICKER_HANDOFF_LOAD_WARNING };
      }
      return {};
    } catch (error) {
      console.warn('Picker handoff consumption failed:', error);
      return { warning: PICKER_HANDOFF_LOAD_WARNING };
    }
  }
}
