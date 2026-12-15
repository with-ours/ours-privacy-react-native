import { OursPrivacyConfig } from '@oursprivacy/react-native/javascript/oursprivacy-config';

// jest_setup.js mocks the adapter for every other suite; test the real one.
const { AsyncStorageAdapter } = jest.requireActual(
  '../javascript/oursprivacy-storage',
);

describe('AsyncStorageAdapter error logging', () => {
  const token = 'storage-log-token';
  const failing = {
    getItem: jest.fn().mockRejectedValue(new Error('disk')),
    setItem: jest.fn().mockRejectedValue(new Error('disk')),
    removeItem: jest.fn().mockRejectedValue(new Error('disk')),
  };
  let errorSpy;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    OursPrivacyConfig.getInstance().setLoggingEnabled(token, false);
  });

  it.each([
    ['getItem', (adapter) => adapter.getItem(`OURSPRIVACY_${token}_DEVICE_ID`)],
    [
      'setItem',
      (adapter) => adapter.setItem(`OURSPRIVACY_${token}_DEVICE_ID`, 'x'),
    ],
    [
      'removeItem',
      (adapter) => adapter.removeItem(`OURSPRIVACY_${token}_DEVICE_ID`),
    ],
  ])(
    'logs a failed %s for the token that owns the key when its logging is on',
    async (_name, call) => {
      OursPrivacyConfig.getInstance().setLoggingEnabled(token, true);
      await call(new AsyncStorageAdapter(failing));
      expect(errorSpy).toHaveBeenCalledWith(
        '[OursPrivacy]',
        expect.stringContaining('storage'),
      );
    },
  );

  it('stays quiet when that token has logging off', async () => {
    await new AsyncStorageAdapter(failing).getItem(
      `OURSPRIVACY_${token}_DEVICE_ID`,
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
