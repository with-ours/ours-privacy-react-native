import { OursPrivacyConfig } from './oursprivacy-config';
import { OursPrivacyLogger } from './oursprivacy-logger';

const logStorageError = (key, message) => {
  const token = OursPrivacyConfig.getInstance().getTokenForStorageKey(key);
  if (token !== undefined) OursPrivacyLogger.error(token, message);
};

export class AsyncStorageAdapter {
  constructor(storage) {
    if (!storage) {
      try {
        const mod = require('@react-native-async-storage/async-storage');
        this.storage = mod.default || mod;
      } catch {
        console.error(
          "[@RNC/AsyncStorage]: NativeModule: AsyncStorage is null. Please run 'npm install @react-native-async-storage/async-storage' or follow the OursPrivacy guide to set up your own Storage class.",
        );
        console.error('[OursPrivacy] Falling back to in-memory storage');
        this.storage = new InMemoryStorage();
      }
    } else {
      this.storage = storage;
    }
  }

  async getItem(key) {
    try {
      return await this.storage.getItem(key);
    } catch {
      logStorageError(key, 'error getting item from storage');
      return null;
    }
  }

  async setItem(key, value) {
    try {
      await this.storage.setItem(key, value);
    } catch {
      logStorageError(key, 'error setting item in storage');
    }
  }

  getItemStrict(key) {
    return this.storage.getItem(key);
  }

  setItemStrict(key, value) {
    return this.storage.setItem(key, value);
  }

  async removeItem(key) {
    try {
      await this.storage.removeItem(key);
    } catch {
      logStorageError(key, 'error removing item from storage');
    }
  }
}

class InMemoryStorage {
  constructor() {
    this.store = {};
  }

  async getItem(key) {
    return Object.prototype.hasOwnProperty.call(this.store, key)
      ? this.store[key]
      : null;
  }

  async setItem(key, value) {
    this.store[key] = value;
  }

  async removeItem(key) {
    delete this.store[key];
  }
}
