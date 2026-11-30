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

const tooLong = 'v'.repeat(401);

const createSdk = async (token, options = {}) => {
  const { OursPrivacyConfig } = require('../javascript/oursprivacy-config');
  jest
    .spyOn(OursPrivacyConfig.prototype, 'getFlushInterval')
    .mockReturnValue(60 * 60 * 1000);
  const { OursPrivacy } = require('@oursprivacy/react-native');
  const op = new OursPrivacy();
  await op.init(token, { storage: memoryStorage(), ...options });
  return op;
};

describe('visitor ID length limit', () => {
  let warn;

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    jest.clearAllMocks();
    fetchMock.resetMocks();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('PC-14 setVisitorId ignores an ID over 400 characters with a warning', async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {});
    const op = await createSdk('length-method-token');
    op.setLoggingEnabled(true);
    await op.setVisitorId('known-visitor');

    await op.setVisitorId(tooLong);

    expect(op.getVisitorId()).toBe('known-visitor');
    expect(warn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('400'),
    );
  });

  it('PC-14 setVisitorId accepts an ID of exactly 400 characters', async () => {
    const op = await createSdk('length-boundary-token');
    const maximum = 'v'.repeat(400);

    await op.setVisitorId(maximum);

    expect(op.getVisitorId()).toBe(maximum);
  });

  it('PC-14 the visitorId init option ignores an ID over 400 characters', async () => {
    const op = await createSdk('length-option-token', { visitorId: tooLong });

    expect(op.getVisitorId()).not.toBe(tooLong);
    expect(op.getVisitorId()).toEqual(expect.any(String));
  });

  it('PC-14 a deep link ignores an ID over 400 characters', async () => {
    const op = await createSdk('length-link-token');
    const before = op.getVisitorId();

    await op.trackDeepLink(`myapp://open?ours_visitor_id=${tooLong}`);

    expect(op.getVisitorId()).toBe(before);
  });
});
