import fetchMock from 'jest-fetch-mock';

jest.unmock('../javascript/oursprivacy-storage');

fetchMock.enableMocks();

const token = 'opt-out-token';

const memoryStorage = () => {
  const values = new Map();
  let fails = () => false;
  return {
    values,
    failWhen: (predicate) => {
      fails = predicate;
    },
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      if (fails(key, value)) throw new Error('storage is full');
      values.set(key, value);
    },
    removeItem: async (key) => {
      if (fails(key)) throw new Error('storage is full');
      values.delete(key);
    },
  };
};

let instances = [];
let changeAppState;

const start = async (storage, { appState = 'active', ...options } = {}) => {
  jest.resetModules();
  const { AppState } = require('react-native');
  AppState.currentState = appState;
  AppState.addEventListener = (_event, handler) => {
    changeAppState = handler;
    return { remove: () => {} };
  };
  const { OursPrivacy } = require('../index');
  const { OursPrivacyConfig } = require('../javascript/oursprivacy-config');
  jest
    .spyOn(OursPrivacyConfig.prototype, 'getFlushInterval')
    .mockReturnValue(3_600_000);
  const op = new OursPrivacy();
  await op.init(token, { storage, ...options });
  instances.push(op);
  return op;
};

const storedEvents = (storage) => JSON.stringify([...storage.values.entries()]);

describe('opt-out', () => {
  beforeEach(() => {
    fetchMock.resetMocks();
    fetchMock.mockResponse(JSON.stringify({ success: true }));
  });

  afterEach(async () => {
    await Promise.all(instances.map((op) => op.oursprivacyImpl.dispose()));
    instances = [];
    jest.restoreAllMocks();
  });

  it('PC-04 opt-out rotates the visitor ID', async () => {
    const storage = memoryStorage();
    const op = await start(storage, { visitorId: 'before-opt-out' });
    await op.optOutTracking();
    const rotated = op.getVisitorId();
    expect(rotated).toBeTruthy();
    expect(rotated).not.toBe('before-opt-out');

    const restarted = await start(storage);
    expect(restarted.getVisitorId()).toBe(rotated);
    expect(restarted.hasOptedOutTracking()).toBe(true);
  });

  it('PC-05 events after opt-out carry is_manually_set_id = true', async () => {
    const storage = memoryStorage();
    const op = await start(storage);
    await op.optOutTracking();
    const rotated = op.getVisitorId();
    await op.optInTracking();
    await op.flush();

    const bodies = fetchMock.mock.calls.map(([, request]) =>
      JSON.parse(request.body),
    );
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body.is_manually_set_id).toBe(true);
      expect(body.data.map((item) => item.visitor_id)).toEqual(
        body.data.map(() => rotated),
      );
    }
  });

  it('clears queued events when saving the decision fails', async () => {
    const storage = memoryStorage();
    const op = await start(storage, { visitorId: 'before-opt-out' });
    op.updateDefaultEventProperties({ plan: 'secret-plan' });
    await op.track('secret-event');
    expect(storedEvents(storage)).toContain('secret-event');

    storage.failWhen((key) => key.includes('_OPT_OUT'));
    await expect(op.optOutTracking()).rejects.toThrow('storage is full');
    expect(op.hasOptedOutTracking()).toBe(true);
    expect(storedEvents(storage)).not.toContain('secret-event');

    storage.failWhen(() => false);
    await op.optInTracking();
    await op.track('after');
    await op.flush();
    const sent = fetchMock.mock.calls.map(([, request]) => request.body).join();
    expect(sent).toContain('after');
    expect(sent).not.toContain('secret');
    expect(sent).not.toContain('before-opt-out');
  });

  it('never sends events from before an opt-out whose queue could not be cleared', async () => {
    const storage = memoryStorage();
    const op = await start(storage, { visitorId: 'before-opt-out' });
    await op.track('secret-event');

    storage.failWhen(() => true);
    await expect(op.optOutTracking()).rejects.toThrow('storage is full');
    storage.failWhen(() => false);
    await op.optInTracking();
    await op.track('after');
    await op.flush();

    const sent = fetchMock.mock.calls.map(([, request]) => request.body).join();
    expect(sent).toContain('after');
    expect(sent).not.toContain('secret-event');
    expect(sent).not.toContain('before-opt-out');
    expect(storedEvents(storage)).not.toContain('secret-event');
  });

  const sentBodies = () =>
    fetchMock.mock.calls.map(([, request]) => request.body).join();

  it.each([
    ['the visitor ID', (key) => key.endsWith('_DEVICE_ID')],
    [
      'every identity key',
      (key) =>
        key.endsWith('_DEVICE_ID') ||
        key.endsWith('_IS_MANUALLY_SET_ID') ||
        key.endsWith('_OPT_OUT_ROTATED_V1'),
    ],
  ])(
    'never resumes under the old visitor ID after a restart when saving %s failed',
    async (_, fails) => {
      const storage = memoryStorage();
      const op = await start(storage, { visitorId: 'before-opt-out' });
      storage.failWhen(fails);
      await expect(op.optOutTracking()).rejects.toThrow('storage is full');
      expect(op.getVisitorId()).not.toBe('before-opt-out');
      await op.oursprivacyImpl.dispose();

      storage.failWhen(() => false);
      const restarted = await start(storage);
      expect(restarted.hasOptedOutTracking()).toBe(true);
      expect(restarted.getVisitorId()).not.toBe('before-opt-out');
      await restarted.optInTracking();
      await restarted.flush();
      expect(sentBodies()).toContain('$opt_in');
      expect(sentBodies()).not.toContain('before-opt-out');
    },
  );

  it('keeps tracking closed until the new visitor ID is saved', async () => {
    const storage = memoryStorage();
    const op = await start(storage, { visitorId: 'before-opt-out' });
    storage.failWhen((key) => key.endsWith('_DEVICE_ID'));
    await expect(op.optOutTracking()).rejects.toThrow('storage is full');
    await expect(op.optInTracking()).rejects.toThrow('storage is full');
    expect(op.hasOptedOutTracking()).toBe(true);

    storage.failWhen(() => false);
    await op.optInTracking();
    const rotated = op.getVisitorId();
    expect(rotated).not.toBe('before-opt-out');
    await op.oursprivacyImpl.dispose();
    const restarted = await start(storage);
    expect(restarted.getVisitorId()).toBe(rotated);
    expect(restarted.hasOptedOutTracking()).toBe(false);
  });

  it('replaces the visitor ID once for an opt-out stored by an older version', async () => {
    const storage = memoryStorage();
    await start(storage, { visitorId: 'before-opt-out' });
    storage.values.set(`OURSPRIVACY_${token}_OPT_OUT`, 'true');
    storage.values.set(`OURSPRIVACY_${token}_OPT_OUT_DECISION_V1`, 'true');

    const upgraded = (await start(storage)).getVisitorId();
    expect(upgraded).not.toBe('before-opt-out');
    expect((await start(storage)).getVisitorId()).toBe(upgraded);
  });

  it('keeps the visitor ID when tracking is only opted out by default', async () => {
    const storage = memoryStorage();
    const op = await start(storage, { optOutTrackingByDefault: true });
    const visitorId = op.getVisitorId();
    const restarted = await start(storage, { optOutTrackingByDefault: true });
    await restarted.optInTracking();
    expect(restarted.getVisitorId()).toBe(visitorId);
  });

  it('keeps a completed rotation, and an ID chosen while opted out, across restarts', async () => {
    const storage = memoryStorage();
    const op = await start(storage);
    await op.optOutTracking();
    await op.setVisitorId('chosen-while-out');
    await op.oursprivacyImpl.dispose();
    const restarted = await start(storage);
    expect(restarted.getVisitorId()).toBe('chosen-while-out');
    await restarted.optInTracking();
    expect(restarted.getVisitorId()).toBe('chosen-while-out');
  });

  it('never replays automatic events left in the outbox by a failed opt-out', async () => {
    const storage = memoryStorage();
    const op = await start(storage, {
      visitorId: 'before-opt-out',
      trackAutomaticEvents: true,
      appState: 'background',
    });
    // The queue refuses the automatic events, so they wait in the outbox.
    storage.failWhen((key) => key.endsWith('_QUEUE'));
    await changeAppState('active');
    expect(storedEvents(storage)).toContain('$mobile_app_open');

    storage.failWhen((key) => key.endsWith('_MOBILE_SESSION_V1'));
    await expect(op.optOutTracking()).rejects.toThrow('storage is full');
    await expect(op.optInTracking()).rejects.toThrow('storage is full');
    expect(op.hasOptedOutTracking()).toBe(true);

    storage.failWhen(() => false);
    await op.optInTracking();
    await op.flush();
    expect(sentBodies()).toContain('$opt_in');
    expect(sentBodies()).toContain('$mobile_first_open');
    expect(sentBodies()).not.toContain('before-opt-out');
  });
});
