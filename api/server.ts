import { createServer, type Server } from 'node:http';

// Keep the entry point loadable even when a backend dependency fails at startup.
// Vercel can then serve a useful JSON error instead of FUNCTION_INVOCATION_FAILED.
let backend: Promise<Server> | undefined;
function loadBackend() {
  backend ??= import('../server/index.js').then((module) => module.default);
  return backend;
}
function unavailable() {
  return {
    error: 'The match service is temporarily unavailable. Please try again shortly.',
    code: 'BACKEND_STARTUP_FAILED',
  };
}

function logStartupError(context: string, error: unknown) {
  let detail = error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error';
  for (const key of ['JWT_SECRET', 'GROQ_API_KEY', 'VAPID_PRIVATE_KEY']) {
    const value = process.env[key];
    if (value) detail = detail.split(value).join('[redacted]');
  }
  detail = detail.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi, '[redacted service URL]');
  console.error(context, { detail });
}
const gateway = createServer(async (request, response) => {
  try {
    (await loadBackend()).emit('request', request, response);
  } catch (error) {
    logStartupError('Backend startup failed', error);
    response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '5' });
    response.end(JSON.stringify(unavailable()));
  }
});
gateway.on('upgrade', async (request, socket, head) => {
  try {
    (await loadBackend()).emit('upgrade', request, socket, head);
  } catch (error) {
    logStartupError('WebSocket startup failed', error);
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 5\r\n\r\n');
  }
});
export default gateway;
