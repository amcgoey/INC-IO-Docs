export type PickerEnv = 'dev' | 'prod';

export interface PickerServerConfig {
  readonly clientId: string;
  readonly apiKey: string;
  readonly appId: string;
  readonly env: PickerEnv;
  readonly port: number;
}

function requireNonEmptyEnv(
  env: Record<string, string | undefined>,
  name: string,
): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing or empty required environment variable: ${name}`);
  }
  return value;
}

function parsePickerEnv(env: Record<string, string | undefined>): PickerEnv {
  const value = requireNonEmptyEnv(env, 'PICKER_ENV');
  if (value !== 'dev' && value !== 'prod') {
    throw new Error(`Invalid PICKER_ENV "${value}": expected "dev" or "prod"`);
  }
  return value;
}

function parsePort(env: Record<string, string | undefined>): number {
  const raw = env['PORT'];
  if (raw === undefined || raw.trim() === '') {
    return 8080;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid PORT "${raw}": expected an integer between 0 and 65535`);
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT "${raw}": expected an integer between 0 and 65535`);
  }
  return port;
}

/**
 * Validates required Picker server environment variables and port configuration.
 */
export function loadConfig(env: Record<string, string | undefined>): PickerServerConfig {
  return {
    clientId: requireNonEmptyEnv(env, 'PICKER_OAUTH_CLIENT_ID'),
    apiKey: requireNonEmptyEnv(env, 'PICKER_API_KEY'),
    appId: requireNonEmptyEnv(env, 'PICKER_APP_ID'),
    env: parsePickerEnv(env),
    port: parsePort(env),
  };
}
