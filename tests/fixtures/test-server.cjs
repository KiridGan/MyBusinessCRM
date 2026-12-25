const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');

const projectRef = 'stagefixture';
const publishableKey = 'sb_publishable_STAGE_FIXTURE';
const apiOrigin = `https://${projectRef}.supabase.co`;
const profile = {projectRef, publishableKey};
const scope = '/MyBusinessCRM-test/';

async function startTestServer(t, content = profile) {
  const {createTestServer} = await import('../../scripts/serve-test.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crm-test-profile-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'profile.json');
  if (content !== null) await fs.writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
  const server = await createTestServer(file, {allowedProject:projectRef});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const {port} = server.address();
  function publishWorkerUpdate() {
    server.prependListener('request', (request, response) => {
      if (request.url !== scope + 'service-worker.js') return;
      const end = response.end.bind(response);
      response.end = body => end(body + '\n// synthetic worker update\n');
    });
  }
  return {port, origin: `http://localhost:${port}`, page: `http://localhost:${port}${scope}`, publishWorkerUpdate};
}

module.exports = {profile, apiOrigin, scope, startTestServer};
