import fetchMock from 'jest-fetch-mock';

jest.unmock('../javascript/oursprivacy-storage');

fetchMock.enableMocks();

const memoryStorage = () => {
  const values = new Map();
  return {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => values.set(key, value),
    removeItem: async (key) => values.delete(key),
  };
};

const requestSizes = () =>
  fetchMock.mock.calls.map(
    ([, options]) => JSON.parse(options.body).data.length,
  );

const queueEventsAndFlush = async (token, flushBatchSize, count) => {
  const { OursPrivacyConfig } = require('../javascript/oursprivacy-config');
  jest
    .spyOn(OursPrivacyConfig.prototype, 'getFlushInterval')
    .mockReturnValue(60 * 60 * 1000);
  const { OursPrivacy } = require('@oursprivacy/react-native');
  const op = new OursPrivacy();
  await op.init(token, { storage: memoryStorage() });
  op.setFlushBatchSize(flushBatchSize);
  for (let index = 0; index < count; index += 1) {
    await op.track('queued_event', { index });
  }
  await op.flush();
};

describe('flush batch size', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    jest.clearAllMocks();
    fetchMock.resetMocks();
    fetchMock.mockImplementation(
      async (_url, options) =>
        new Response(
          JSON.stringify({
            success: true,
            accepted: JSON.parse(options.body).data.length,
            rejected: [],
          }),
          { status: 200 },
        ),
    );
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('PC-15 flush batch size clamps to 50', async () => {
    await queueEventsAndFlush('batch-upper-token', 500, 60);

    expect(requestSizes()[0]).toBe(50);
    expect(requestSizes().reduce((total, size) => total + size, 0)).toBe(60);
  });

  it('PC-15 flush batch size clamps to 1', async () => {
    await queueEventsAndFlush('batch-lower-token', 0, 3);

    expect(requestSizes()).toEqual([1, 1, 1]);
  });
});
