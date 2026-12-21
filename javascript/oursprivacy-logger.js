import { OursPrivacyConfig } from './oursprivacy-config';
import { describeError } from './oursprivacy-utils';

export class OursPrivacyLogger {
  static _shouldLog(token) {
    return OursPrivacyConfig.getInstance().getLoggingEnabled(token);
  }

  static _prependPrefix(args) {
    return ['[OursPrivacy]', ...args];
  }

  static log(token, ...args) {
    if (OursPrivacyLogger._shouldLog(token)) {
      console.log(...OursPrivacyLogger._prependPrefix(args));
    }
  }

  static info(token, ...args) {
    if (OursPrivacyLogger._shouldLog(token)) {
      console.info(...OursPrivacyLogger._prependPrefix(args));
    }
  }

  static warn(token, ...args) {
    if (OursPrivacyLogger._shouldLog(token)) {
      console.warn(...OursPrivacyLogger._prependPrefix(args));
    }
  }

  static error(token, ...args) {
    if (OursPrivacyLogger._shouldLog(token)) {
      console.error(...OursPrivacyLogger._prependPrefix(args));
    }
  }
}

export function logFailure(token, error) {
  OursPrivacyLogger.error(token, `SDK call failed: ${describeError(error)}`);
}
