import { after } from 'node:test';
import { createServer } from 'vite';

/** Load a TypeScript source module through Vite's SSR pipeline and close the server after the file's tests. */
export async function loadModule(path) {
  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  after(async () => {
    await server.close();
  });
  return await server.ssrLoadModule(path);
}
