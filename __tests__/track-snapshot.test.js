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

const sentEvents = () =>
  fetchMock.mock.calls.flatMap(([, options]) => JSON.parse(options.body).data);

const initSdk = async (token) => {
  const { OursPrivacyConfig } = require('../javascript/oursprivacy-config');
  jest
    .spyOn(OursPrivacyConfig.prototype, 'getFlushInterval')
    .mockReturnValue(60 * 60 * 1000);
  const { OursPrivacy } = require('@oursprivacy/react-native');
  const op = new OursPrivacy();
  await op.init(token, { storage: memoryStorage() });
  return op;
};

describe('call-time snapshot of caller objects', () => {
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

  it('PC-08 mutating track() properties afterwards does not change the sent event', async () => {
    const op = await initSdk('snapshot-track-token');
    const when = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    const properties = { a: 1, nested: { b: 1 }, list: [1], when };
    const userProperties = { email: 'first@example.test' };

    const tracked = op.track('e', properties, userProperties);
    properties.a = 2;
    properties.nested.b = 2;
    properties.list.push(2);
    when.setUTCFullYear(2030);
    userProperties.email = 'second@example.test';
    await tracked;
    properties.nested.b = 3;
    await op.flush();

    const sent = sentEvents().find((event) => event.event === 'e');
    expect(sent.eventProperties).toEqual(
      expect.objectContaining({
        a: 1,
        nested: { b: 1 },
        list: [1],
        when: '2026-01-02T03:04:05.000Z',
      }),
    );
    expect(sent.userProperties).toEqual({ email: 'first@example.test' });
  });

  it('PC-08 mutating identify() user properties afterwards does not change the sent event', async () => {
    const op = await initSdk('snapshot-identify-token');
    const userProperties = {
      externalId: 'user-1',
      customProperties: { plan: { tier: 'basic' } },
    };

    const identified = op.identify(userProperties);
    userProperties.externalId = 'user-2';
    userProperties.customProperties.plan.tier = 'pro';
    await identified;
    userProperties.customProperties.plan.tier = 'enterprise';
    await op.flush();

    const sent = sentEvents().find((event) => event.event === '$identify');
    expect(sent.userProperties).toEqual({
      external_id: 'user-1',
      custom_properties: { plan: { tier: 'basic' } },
    });
  });
});
