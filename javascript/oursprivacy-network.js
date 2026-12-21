import { OursPrivacyLogger } from './oursprivacy-logger';
import { describeError } from './oursprivacy-utils';

export class OursPrivacyHttpError extends Error {
  constructor(message, errorCode) {
    super(message);
    this.name = 'OursPrivacyHttpError';
    this.code = errorCode;
  }
}

class OursPrivacyRequestCancelledError extends Error {
  constructor() {
    super('Request cancelled after tracking opt-out');
    this.name = 'OursPrivacyRequestCancelledError';
  }
}

// A request that hasn't finished (headers and body) by then is aborted and
// retried like any other transient failure (PC-17; Android reads time out at 30 s).
export const REQUEST_TIMEOUT_MS = 30000;

export const OursPrivacyNetwork = (() => {
  const activeRequests = new Map();

  const cancelRequests = (token) => {
    for (const controller of activeRequests.get(token) || []) {
      controller.abort();
    }
  };

  const waitForRetry = (duration, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new OursPrivacyRequestCancelledError());
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, duration);
      const onAbort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(new OursPrivacyRequestCancelledError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });

  const sendRequest = async ({
    token,
    endpoint,
    data,
    serverURL,
    isManuallySetId = false,
    retryCount = 0,
  }) => {
    const url = `${serverURL}${endpoint}`;
    const controller = new AbortController();
    let requests = activeRequests.get(token);
    if (!requests) {
      requests = new Set();
      activeRequests.set(token, requests);
    }
    requests.add(controller);

    const attempt = async (count) => {
      if (controller.signal.aborted) {
        throw new OursPrivacyRequestCancelledError();
      }
      OursPrivacyLogger.log(token, `Sending request, endpoint: ${endpoint}`);
      const attemptController = new AbortController();
      const onCancel = () => attemptController.abort();
      controller.signal.addEventListener('abort', onCancel, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, REQUEST_TIMEOUT_MS);
      try {
        let responseText;
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token,
              is_manually_set_id: isManuallySetId,
              data,
            }),
            signal: attemptController.signal,
          });

          if (controller.signal.aborted) {
            throw new OursPrivacyRequestCancelledError();
          }
          if (!response.ok) {
            throw new OursPrivacyHttpError(
              `HTTP error! status: ${response.status}`,
              response.status,
            );
          }
          responseText = await response.text();
        } catch (error) {
          if (timedOut && !controller.signal.aborted) {
            const timeout = new Error(
              `Request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds`,
              { cause: error },
            );
            timeout.name = 'TimeoutError';
            throw timeout;
          }
          throw error;
        } finally {
          // onCancel stays attached: an opt-out during a later backoff still
          // aborts this attempt's signal, and it is released with `controller`.
          clearTimeout(timer);
        }
        if (controller.signal.aborted) {
          throw new OursPrivacyRequestCancelledError();
        }
        let responseBody;
        try {
          responseBody = responseText === '' ? {} : JSON.parse(responseText);
        } catch (error) {
          error.invalidAcknowledgment = true;
          throw error;
        }
        OursPrivacyLogger.log(
          token,
          `OursPrivacy batch sent successfully, endpoint: ${endpoint}`,
        );
        return responseBody;
      } catch (error) {
        if (controller.signal.aborted) {
          throw new OursPrivacyRequestCancelledError();
        }
        if (error.invalidAcknowledgment) throw error;
        if (
          error.code >= 400 &&
          error.code < 500 &&
          ![403, 408, 425, 429].includes(error.code)
        ) {
          throw new OursPrivacyHttpError(
            `HTTP error! status: ${error.code}`,
            error.code,
          );
        }
        OursPrivacyLogger.warn(
          token,
          `API request failed: ${describeError(error)}`,
        );
        const maxRetries = 5;
        const backoff = Math.min(2 ** count * 2000, 60000);
        if (count < maxRetries) {
          OursPrivacyLogger.log(
            token,
            `Retrying in ${backoff / 1000} seconds...`,
          );
          await waitForRetry(backoff, controller.signal);
          return attempt(count + 1);
        }
        OursPrivacyLogger.warn(token, 'Max retries reached. Giving up.');
        throw new OursPrivacyHttpError(
          `HTTP error! status: ${error.code}`,
          error.code,
        );
      }
    };

    try {
      return await attempt(retryCount || 0);
    } finally {
      requests.delete(controller);
      if (requests.size === 0) activeRequests.delete(token);
    }
  };

  return { sendRequest, cancelRequests };
})();
