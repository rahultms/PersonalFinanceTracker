import { startServer } from './backend/src/server.ts';
import { sanitizeDatabaseErrorMessage } from './backend/src/db/index.ts';

startServer().catch((err) => {
  console.error('[Startup Fatal] Process exiting due to startup failure:', sanitizeDatabaseErrorMessage(err));
  process.exit(1);
});
