jest.unmock('../javascript/oursprivacy-storage');

const memoryStorage = () => {
  const values = new Map();
  return {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => values.set(key, value),
    removeItem: async (key) => values.delete(key),
  };
};

const queuedDefaultProperties = async (token, platform) => {
  Object.assign(require('react-native').Platform, platform);
  const { OursPrivacyConfig } = require('../javascript/oursprivacy-config');
  jest
    .spyOn(OursPrivacyConfig.prototype, 'getFlushInterval')
    .mockReturnValue(60 * 60 * 1000);
  const { OursPrivacy } = require('@oursprivacy/react-native');
  const {
    OursPrivacyQueueManager,
  } = require('../javascript/oursprivacy-queue');
  const { OursPrivacyType } = require('../javascript/oursprivacy-constants');
  const op = new OursPrivacy();
  await op.init(token, { storage: memoryStorage() });
  await op.track('os_version_check');
  const queued = OursPrivacyQueueManager.getQueue(
    token,
    OursPrivacyType.EVENTS,
  );
  return queued.find((item) => item.event === 'os_version_check')
    .defaultProperties;
};

describe('os_version default property', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('PC-20 os_version is the Android release, not the API level', async () => {
    const defaults = await queuedDefaultProperties('android-os-token', {
      OS: 'android',
      Version: 34,
      constants: { Release: '14', Model: 'Pixel 8', Manufacturer: 'Google' },
    });

    expect(defaults.os_name).toBe('Android');
    expect(defaults.os_version).toBe('14');
  });

  it('PC-20 os_version is the iOS release', async () => {
    const defaults = await queuedDefaultProperties('ios-os-token', {
      OS: 'ios',
      Version: '17.4',
      constants: { Model: 'iPhone' },
    });

    expect(defaults.os_name).toBe('iOS');
    expect(defaults.os_version).toBe('17.4');
  });
});
