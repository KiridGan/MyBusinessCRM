const {chromium} = require('playwright');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const fixtureExpiry = Math.floor(Date.now() / 1000) + 3600;
const fixtureSignature = randomUUID();
const fixtureRefreshPrefix = randomUUID();
const mockPassword = randomUUID();

function mockAccessToken(id) {
  const header = Buffer.from(JSON.stringify({alg: 'HS256', typ: 'JWT'})).toString('base64url');
  const claims = Buffer.from(JSON.stringify({sub: id, role: 'authenticated', exp: fixtureExpiry})).toString('base64url');
  return [header, claims, fixtureSignature].join('.');
}

function mockRefreshToken(id) {
  return fixtureRefreshPrefix + id;
}

function mockPage(rows, url) {
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Number(url.searchParams.get('limit') ?? rows.length);
  return rows.slice(offset, offset + limit);
}

// PostgreSQL gives pre-existing rows a default and assigns a new UUID on write.
function mockRevisionMatches(row, url) {
  row.crm_revision ??= '00000000-0000-0000-0000-000000000000';
  const expected = url.searchParams.get('crm_revision');
  return !expected || expected === 'eq.' + row.crm_revision;
}

function reviseMockRow(row, changes = {}) {
  return {...row, ...changes, crm_revision: randomUUID()};
}

async function blockUnexpectedRequest(route) {
  const {origin} = new URL(route.request().url());
  await route.abort('blockedbyclient');
  throw Error('Unexpected network request to ' + origin);
}

function launchMockBrowser() {
  return chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    ...(process.platform==='darwin'?{chromiumSandbox:true}:{}),
    args: [
      '--no-proxy-server',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
    ],
  });
}

function readAsset(file, origin, apiOrigin, path = '/') {
  const contents = fs.readFileSync(file);
  if (!file.endsWith('/index.html')) return contents;
  const profile = JSON.stringify({mode: 'production', origin, path, apiOrigin});
  return contents.toString().replace(
    /(<script type="application\/json" id="crm-launch-profile">)[^<]+/,
    (_, open) => open + profile,
  );
}

module.exports = {
  launchMockBrowser, readAsset, mockAccessToken, mockRefreshToken, mockPassword, mockPage,
  blockUnexpectedRequest, mockRevisionMatches, reviseMockRow
};
