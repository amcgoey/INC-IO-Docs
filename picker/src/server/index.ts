import path from 'node:path';
import { loadConfig } from './config.js';
import { startPickerServer } from './http-server.js';

const config = loadConfig(process.env);
const clientDir = path.resolve(import.meta.dirname, '..', 'client');

const handle = await startPickerServer({ config, clientDir });
console.log(`Picker static server listening on http://${handle.host}:${handle.port} (${config.env})`);

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down Picker server...`);
  void handle.close().then(
    () => process.exit(0),
    (err: unknown) => {
      console.error('Error closing Picker server:', err);
      process.exit(1);
    },
  );
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
