/**
 * Debug logs end up in device consoles, crash reports and support tickets, so
 * they must never carry event data, identifiers, URLs, tokens or raw errors.
 */
const token = 'secret-token';
const secrets = [
  'secret',
  'patient',
  'example.com',
  'before-link',
  'after-link',
];

const memoryStorage = () => {
  const values = new Map();
  let failing = () => false;
  const write = async (key, change) => {
    if (failing(key)) throw new Error(`secret failure for ${key}`);
    change();
  };
  return {
    failWhen: (predicate) => {
      failing = predicate;
    },
    getItem: async (key) => values.get(key) ?? null,
    setItem: (key, value) => write(key, () => values.set(key, value)),
    removeItem: (key) => write(key, () => values.delete(key)),
  };
};

describe('log privacy', () => {
  const levels = ['log', 'info', 'warn', 'error'];
  let op;
  let spies;
  let storage;

  beforeEach(() => {
    spies = levels.map((level) =>
      jest.spyOn(console, level).mockImplementation(() => {}),
    );
    storage = memoryStorage();
  });

  afterEach(async () => {
    await op.oursprivacyImpl.dispose();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const logs = () =>
    spies
      .flatMap((spy) => spy.mock.calls)
      .map((args) =>
        args
          .map((arg) =>
            arg instanceof Error
              ? String(arg)
              : typeof arg === 'string'
                ? arg
                : JSON.stringify(arg),
          )
          .join(' '),
      )
      .join('\n');

  const expectNoSecrets = () => {
    for (const secret of secrets) expect(logs()).not.toContain(secret);
  };

  const start = async (respond) => {
    jest.resetModules();
    jest.doMock('../javascript/oursprivacy-storage', () =>
      jest.requireActual('../javascript/oursprivacy-storage'),
    );
    global.fetch = jest.fn(respond);
    const { OursPrivacy } = require('../index');
    const { OursPrivacyConfig } = require('../javascript/oursprivacy-config');
    OursPrivacyConfig.getInstance().setLoggingEnabled(token, true);
    op = new OursPrivacy();
    await op.init(token, {
      storage,
      visitorId: 'before-link',
      serverURL: 'https://example.com/collect',
    });
    op.setLoggingEnabled(true);
  };

  it('logs an event from track to upload without its data', async () => {
    await start(async () => ({
      ok: true,
      status: 200,
      text: async () => '{}',
    }));
    await op.track(
      'secret-event',
      { diagnosis: 'secret-diagnosis' },
      { email: 'patient@secret.test' },
    );
    await op.identify({ externalId: 'patient-7' });
    await op.trackDeepLink(
      'https://example.com/?ours_visitor_id=after-link&q=secret',
    );
    await op.flush();

    expect(global.fetch).toHaveBeenCalled();
    expect(logs()).toContain('Tracking an event');
    expect(logs()).toContain('Event added to queue');
    expect(logs()).toContain('batch sent successfully');
    expectNoSecrets();
  });

  it('logs why an upload failed without the raw error', async () => {
    await start(async () => {
      throw new TypeError('cannot reach https://example.com/secret');
    });
    await op.track('secret-event');
    jest.useFakeTimers();
    const flushed = op.flush();
    await jest.advanceTimersByTimeAsync(200_000);
    await flushed;

    expect(logs()).toContain('API request failed: TypeError');
    expectNoSecrets();
  });

  it('logs the HTTP status of a failed upload', async () => {
    await start(async () => ({ ok: false, status: 400 }));
    await op.track('secret-event');
    storage.failWhen((key) => key.endsWith('_QUEUE'));
    await op.flush();

    expect(logs()).toContain('Failed to save rejected batch removal: Error');
    storage.failWhen(() => false);
    global.fetch.mockImplementation(async () => ({ ok: false, status: 503 }));
    jest.useFakeTimers();
    const flushed = op.flush();
    await jest.advanceTimersByTimeAsync(200_000);
    await flushed;
    expect(logs()).toContain('HTTP 503');
    expectNoSecrets();
  });

  it('logs a failed call without the raw storage error', async () => {
    await start(async () => ({
      ok: true,
      status: 200,
      text: async () => '{}',
    }));
    storage.failWhen((key) => key.endsWith('_QUEUE'));
    await expect(op.track('secret-event')).rejects.toThrow('secret failure');

    expect(logs()).toContain('SDK call failed: Error');
    expectNoSecrets();
  });
});
