// Exercise the source or packaged Vercel entry point with VERCEL=1.
const { default: server } = await import(process.env.TEST_FUNCTION_ENTRY ?? '../api/server.ts');
server.listen(Number(process.env.PORT), '127.0.0.1');
