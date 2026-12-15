import {
  defaultBatchSize,
  defaultFlushInterval,
  defaultServerURL,
  maxBatchSize,
  minBatchSize,
} from './oursprivacy-constants';

import { OursPrivacyLogger } from './oursprivacy-logger';

export class OursPrivacyConfig {
  static instance;

  static getInstance() {
    if (!OursPrivacyConfig.instance) {
      OursPrivacyConfig.instance = new OursPrivacyConfig();
    }
    return OursPrivacyConfig.instance;
  }

  constructor() {
    if (OursPrivacyConfig.instance) {
      throw new Error(`Use OursPrivacyConfig.getInstance()`);
    }
    this._config = {};
  }

  setLoggingEnabled(token, loggingEnabled) {
    this._config[token] = {
      ...this._config[token],
      loggingEnabled,
    };
    if (loggingEnabled) {
      console.info(`OursPrivacy Logging Enabled`);
    } else {
      console.info(`OursPrivacy Logging Disabled`);
    }
  }

  // Storage keys are `OURSPRIVACY_<token>_...`; returns the configured token
  // that owns `key`, so storage errors log under that token's setting.
  getTokenForStorageKey(key) {
    if (typeof key !== 'string') return undefined;
    let owner;
    for (const token of Object.keys(this._config)) {
      if (
        key.startsWith(`OURSPRIVACY_${token}_`) &&
        (owner === undefined || token.length > owner.length)
      ) {
        owner = token;
      }
    }
    return owner;
  }

  getLoggingEnabled(token) {
    return (this._config[token] && this._config[token].loggingEnabled) || false;
  }

  setServerURL(token, serverURL) {
    this._config[token] = {
      ...this._config[token],
      serverURL,
    };
    OursPrivacyLogger.log(token, `Set serverURL: ${serverURL}`);
  }

  getServerURL(token) {
    return (
      (this._config[token] && this._config[token].serverURL) || defaultServerURL
    );
  }

  setFlushBatchSize(token, batchSize) {
    if (typeof batchSize !== 'number' || Number.isNaN(batchSize)) {
      OursPrivacyLogger.warn(
        token,
        `Ignoring invalid flush batch size: ${batchSize}`,
      );
      return;
    }
    const clamped = Math.min(
      maxBatchSize,
      Math.max(minBatchSize, Math.floor(batchSize)),
    );
    this._config[token] = {
      ...this._config[token],
      batchSize: clamped,
    };
    OursPrivacyLogger.log(token, `Set flush batch size: ${clamped}`);
  }

  getFlushBatchSize(token) {
    return (
      (this._config[token] && this._config[token].batchSize) || defaultBatchSize
    );
  }

  setFlushInterval(token, flushInterval) {
    this._config[token] = {
      ...this._config[token],
      flushInterval,
    };
    OursPrivacyLogger.log(token, `Set flush interval: ${flushInterval}`);
  }

  getFlushInterval(token) {
    return (
      (this._config[token] && this._config[token].flushInterval) ||
      defaultFlushInterval
    );
  }

  setIsManuallySetId(token, isManuallySetId) {
    this._config[token] = { ...this._config[token], isManuallySetId };
  }

  getIsManuallySetId(token) {
    return (
      (this._config[token] && this._config[token].isManuallySetId) || false
    );
  }

  setOnIngestRejected(token, onIngestRejected) {
    this._config[token] = { ...this._config[token], onIngestRejected };
  }

  getOnIngestRejected(token) {
    return this._config[token]?.onIngestRejected;
  }
}
