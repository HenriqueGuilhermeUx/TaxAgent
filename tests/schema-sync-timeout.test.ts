import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

test('stalled schema response times out and leaves installed schemas intact', { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'taxagent-schema-timeout-'));
  let requests = 0;
  const server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': '100' });
    res.write('partial');
  });
  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const vendor = join(root, 'schemas/vendor/fixture-nfse-test');
    await mkdir(vendor, { recursive: true });
    await writeFile(join(vendor, 'previous.xsd'), 'untouched');
    await writeFile(join(root, 'schemas/registry.json'), JSON.stringify({ sources: { test: {
      id: 'fixture-nfse-test', status: 'active',
      officialUrl: `http://127.0.0.1:${address.port}/schemas.zip`,
      expectedArchiveSha256: '0'.repeat(64),
    } } }));
    // Shorten only the production timeout in this isolated child process.
    // The real fetch and response-body abort behavior remain in use.
    const preload = join(root, 'timeout-preload.cjs');
    await writeFile(preload, "const original = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = ms => original(ms === 60000 ? 500 : ms);");
    const repo = resolve(import.meta.dirname, '..');
    const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
      const child = spawn(join(repo, 'node_modules/.bin/tsx'), [join(repo, 'scripts/sync-nfse-schemas.ts'), '--environment=test'], {
        cwd: root, env: { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require', JSON.stringify(preload)].filter(Boolean).join(' ') },
      });
      let output = '';
      child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
      child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
      const timer = setTimeout(() => child.kill(), 20000);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('close', (code) => { clearTimeout(timer); done({ code, output }); });
    });
    assert.equal(result.code, 1, result.output);
    assert.equal(requests, 3, result.output);
    assert.match(result.output, /retrying/);
    assert.match(result.output, /abort|timeout/i);
    assert.equal(await readFile(join(vendor, 'previous.xsd'), 'utf8'), 'untouched');
    assert.deepEqual(await readdir(vendor), ['previous.xsd']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
