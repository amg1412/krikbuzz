// Exercise the exported Vercel HTTP server with VERCEL=1 in the cluster test.
import server from '../api/server.ts';
server.listen(Number(process.env.PORT), '127.0.0.1');
