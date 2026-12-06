import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = await readFile(new URL('../src/observability/visit-source.ts', import.meta.url), 'utf8');
const {
  VISIT_SOURCE_STORAGE_KEY,
  buildVisitSource,
  captureVisitSource,
  externalReferrer,
  getVisitSource,
} = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString('base64')}`);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

function fakeWindow({ href, referrer = '', storage = memoryStorage() }) {
  const url = new URL(href);
  return {
    location: { host: url.host, pathname: url.pathname, search: url.search },
    document: { referrer },
    sessionStorage: storage,
  };
}

test('externalReferrer keeps origin and path of another site and drops query and fragment', () => {
  assert.equal(
    externalReferrer('https://www.google.com/search?q=free+okra+seeds#x', 'oliviasgarden.org'),
    'https://www.google.com/search'
  );
  assert.equal(externalReferrer('https://chatgpt.com/', 'oliviasgarden.org'), 'https://chatgpt.com');
});

test('externalReferrer ignores this site, empty and non-http referrers', () => {
  assert.equal(externalReferrer('https://oliviasgarden.org/okra', 'oliviasgarden.org'), undefined);
  assert.equal(externalReferrer('', 'oliviasgarden.org'), undefined);
  assert.equal(externalReferrer('not a url', 'oliviasgarden.org'), undefined);
  assert.equal(externalReferrer('android-app://com.google.app/', 'oliviasgarden.org'), undefined);
});

test('buildVisitSource records landing page and UTM tags', () => {
  const win = fakeWindow({
    href: 'https://oliviasgarden.org/okra/how-to-grow-okra?utm_source=chatgpt.com&utm_medium=referral&other=1',
    referrer: 'https://chatgpt.com/',
  });
  const result = buildVisitSource(win, new Date('2026-12-06T10:00:00Z'));
  assert.deepEqual(result, {
    firstSeenAt: '2026-12-06T10:00:00.000Z',
    referrer: 'https://chatgpt.com',
    landingPage: '/okra/how-to-grow-okra',
    utmSource: 'chatgpt.com',
    utmMedium: 'referral',
  });
});

test('captureVisitSource keeps the first touch for the session', () => {
  const storage = memoryStorage();
  captureVisitSource(fakeWindow({ href: 'https://oliviasgarden.org/okra/free-okra-seeds', referrer: 'https://www.bing.com/', storage }));
  captureVisitSource(fakeWindow({ href: 'https://oliviasgarden.org/okra', referrer: 'https://oliviasgarden.org/', storage }));
  const stored = getVisitSource({ sessionStorage: storage });
  assert.equal(stored.landingPage, '/okra/free-okra-seeds');
  assert.equal(stored.referrer, 'https://www.bing.com');
});

test('getVisitSource tolerates missing, corrupt and unavailable storage', () => {
  const storage = memoryStorage();
  assert.equal(getVisitSource({ sessionStorage: storage }), null);
  storage.setItem(VISIT_SOURCE_STORAGE_KEY, '{not json');
  assert.equal(getVisitSource({ sessionStorage: storage }), null);
  const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.equal(getVisitSource({ sessionStorage: throwing }), null);
  assert.doesNotThrow(() => captureVisitSource(fakeWindow({ href: 'https://oliviasgarden.org/', storage: throwing })));
});
