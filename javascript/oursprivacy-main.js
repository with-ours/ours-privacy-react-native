import { Platform, Dimensions, AppState } from 'react-native';
import { OursPrivacyCore } from './oursprivacy-core';
import { OursPrivacyType } from './oursprivacy-constants';
import { OursPrivacyConfig } from './oursprivacy-config';
import { OursPrivacyPersistent } from './oursprivacy-persistent';
import { OursPrivacyQueueManager } from './oursprivacy-queue';
import { OursPrivacyLogger, logFailure } from './oursprivacy-logger';
import packageJson from '../package.json';
import { copyProperties, uuidv4 } from './oursprivacy-utils';
import { parseAttributionFromURL } from './oursprivacy-attribution';
import { MobileSession } from './oursprivacy-mobile-session';
import { AsyncStorageAdapter } from './oursprivacy-storage';
import { normalizeMobilePayload } from './oursprivacy-mobile-payload';

const CHECKPOINT_INTERVAL_MS = 10_000;
const MAX_VISITOR_ID_LENGTH = 400;

// Caller-facing user-property field names are camelCase. The wire format
// (and server schema in @ours/types) is snake_case. Translate at the wire
// boundary here so the rest of the SDK and the queue payload stay snake_case.
const USER_PROPS_WIRE_MAP = {
  externalId: 'external_id',
  phoneNumber: 'phone_number',
  firstName: 'first_name',
  lastName: 'last_name',
  dateOfBirth: 'date_of_birth',
  companyName: 'company_name',
  jobTitle: 'job_title',
  customProperties: 'custom_properties',
};

function toWireUserProperties(userProps) {
  if (!userProps) return userProps;
  const wire = {};
  for (const key of Object.keys(userProps)) {
    const wireKey = USER_PROPS_WIRE_MAP[key] || key;
    wire[wireKey] = userProps[key];
  }
  return wire;
}

export default class OursPrivacyMain {
  constructor(token, storage) {
    this.token = token;
    this.config = OursPrivacyConfig.getInstance();
    this.core = OursPrivacyCore(storage);
    this._coreReady = Promise.resolve(this.core.initialize(token));
    this._coreReady.catch(() => {});
    this.oursprivacyPersistent = OursPrivacyPersistent.getInstance();
    this._mobileStorage = new AsyncStorageAdapter(storage);
    this._mobileSession = this._createMobileSession(token);
    this._pendingOperation = Promise.resolve();
    this._consentRevision = 0;
    this._disposed = false;
    this._trackAutomaticEvents = false;
    this._latestAppState = AppState?.currentState;
    this._hasAppStateEvent = false;
    this._latestAppStateAt = null;
    this._continuingForeground = false;
    this._reusedSession = false;
    this._appForegrounded = this._latestAppState === 'active';
    this._appInactive = false;
    this._checkpointTimer = null;
    this._initialized = false;
    this._defaultEventProperties = {};
    this._defaultUserCustomProperties = {};
    this._defaultUserConsentProperties = {};
    this._attributionDefaultProperties = {};
    this._flushOnBackgroundEnabled = true;
    this._appStateSubscription = null;
    this._subscribeToAppState(token);
  }

  /**
   * Initialize the SDK from a single options bag. All caller-facing keys
   * are camelCase; this is the entry point that converts/applies them.
   */
  async initialize(token, options = {}) {
    return this._serialize(async () => {
      OursPrivacyLogger.log(token, `Initializing OursPrivacy`);

      await this._coreReady;
      await this.oursprivacyPersistent.initializationCompletePromise(token);
      await this.oursprivacyPersistent.resumeOptOutRotation?.(token);
      if (this.oursprivacyPersistent.getIsManuallySetId?.(token)) {
        this.config.setIsManuallySetId(token, true);
      }

      const serverURL =
        (options && options.serverURL) || 'https://cdn.oursprivacy.com';
      this.setServerURL(token, serverURL);
      this.config.setOnIngestRejected(token, options.onIngestRejected);

      // Set opt-out flag BEFORE applying options so that initialURL processing
      // (which may fire $deep_link_opened) respects the opted-out state.
      if (
        !this.oursprivacyPersistent.hasStoredOptOutDecision?.(token) &&
        (this.oursprivacyPersistent.hasStoredOptOutDefault?.(token) ||
          (options.optOutTrackingByDefault &&
            !this.oursprivacyPersistent.getOptedOut(token)))
      ) {
        await this._setOptedOutTrackingFlag(
          token,
          !!options.optOutTrackingByDefault,
          false,
        );
      }

      this._trackAutomaticEvents = options.trackAutomaticEvents === true;
      this._appVersion = options.appVersion;
      this._appBuild = options.appBuild;
      this._mobileSession.appVersion = this._appVersion;
      this._mobileSession.appBuild = this._appBuild;
      this._mobileSession.existingInstall =
        this.oursprivacyPersistent.hasExistingInstall?.(token) === true;
      await this._mobileSession.load();
      await this._applyInitializationOptions(token, options);

      const currentState = this._hasAppStateEvent
        ? this._latestAppState
        : AppState?.currentState;
      const currentStateAt =
        this._mobileSession.state.startedAtMs != null &&
        this._latestAppStateAt?.wallMs < this._mobileSession.state.startedAtMs
          ? undefined
          : this._latestAppStateAt;
      this._appForegrounded = currentState === 'active';
      this._appInactive = currentState === 'inactive';
      this._initialized = true;
      try {
        if (this.oursprivacyPersistent.getOptedOut(token)) {
          await this._mobileSession.disableTracking(
            OursPrivacyQueueManager.hasAcceptedFirstOpen(
              token,
              OursPrivacyType.EVENTS,
            ),
          );
          await OursPrivacyQueueManager.clearQueue(
            token,
            OursPrivacyType.EVENTS,
          );
        } else {
          await this._enqueuePendingFacts(token);
          if (this._appForegrounded && this._isMobilePlatform()) {
            const resumed =
              this._reusedSession &&
              (await this._mobileSession.resume(currentStateAt));
            if (!resumed) {
              await this._mobileSession.foreground(
                this._trackAutomaticEvents,
                true,
                currentStateAt,
                !this._continuingForeground,
              );
            }
            await this._enqueuePendingFacts(token);
            this._startCheckpoint(token);
          } else if (this._reusedSession && this._isMobilePlatform()) {
            if (this._appInactive) {
              await this._mobileSession.pause(currentStateAt);
            } else {
              await this._mobileSession.background(currentStateAt);
            }
            await this._enqueuePendingFacts(token);
          }
        }
        this.core.startProcessingQueue(token);
      } catch (error) {
        this._initialized = false;
        this._stopCheckpoint();
        throw error;
      }
    });
  }

  restoreLifecycle(previous, options) {
    if (!this._hasAppStateEvent && previous._hasAppStateEvent) {
      this._latestAppState = previous._latestAppState;
      this._hasAppStateEvent = true;
    }
    this._continuingForeground =
      previous._appForegrounded &&
      previous._trackAutomaticEvents &&
      previous._mobileSession.foregrounded &&
      !previous._mobileSession.disabled;
    if (
      previous.token === this.token &&
      previous._mobileStorage.storage === this._mobileStorage.storage &&
      previous._trackAutomaticEvents ===
        (options.trackAutomaticEvents === true) &&
      !previous._mobileSession.disabled
    ) {
      this._mobileSession = previous._mobileSession;
      this._reusedSession = true;
    }
  }

  dispose() {
    this._disposed = true;
    this.core.cancelPendingUploads(this.token);
    this._initialized = false;
    this._appStateSubscription?.remove?.();
    this._appStateSubscription = null;
    this._stopCheckpoint();
    this.core.stopProcessingQueue?.();
    return this._pendingOperation.then(() => {
      this._stopCheckpoint();
      this.core.stopProcessingQueue?.();
    });
  }

  _serialize(action) {
    const result = this._pendingOperation.then(action);
    this._pendingOperation = result.catch(() => {});
    return result;
  }

  _isMobilePlatform() {
    return Platform.OS === 'ios' || Platform.OS === 'android';
  }

  _createMobileSession(token) {
    return new MobileSession({
      token,
      storage: {
        getItem: (key) => this._mobileStorage.getItemStrict(key),
        setItem: (key, value) => this._mobileStorage.setItemStrict(key, value),
      },
      wallNow: () => Date.now(),
      monotonicNow: () => globalThis.performance?.now?.() ?? Date.now(),
      getVisitorId: () => this.oursprivacyPersistent.getVisitorId(token),
      getIsManuallySetId: () =>
        this.config.getIsManuallySetId?.(token) ?? false,
    });
  }

  _startCheckpoint(token, retryDelayMs) {
    if (
      this._disposed ||
      this._checkpointTimer ||
      !this._trackAutomaticEvents ||
      !this._appForegrounded ||
      this.oursprivacyPersistent.getOptedOut(token) ||
      !this._isMobilePlatform()
    ) {
      return;
    }
    const delayMs = retryDelayMs ?? this._mobileSession.remainingCheckpointMs();
    if (delayMs == null) return;
    const timer = setTimeout(() => {
      let failed = false;
      this._serialize(async () => {
        if (this._checkpointTimer !== timer || !this._appForegrounded) return;
        await this._mobileSession.checkpoint();
        await this._enqueuePendingFacts(token);
      })
        .catch((error) => {
          failed = true;
          logFailure(token, error);
        })
        .finally(() => {
          if (this._checkpointTimer !== timer) return;
          this._checkpointTimer = null;
          this._startCheckpoint(
            token,
            failed ? CHECKPOINT_INTERVAL_MS : undefined,
          );
        });
    }, delayMs);
    this._checkpointTimer = timer;
  }

  _stopCheckpoint() {
    if (this._checkpointTimer) clearTimeout(this._checkpointTimer);
    this._checkpointTimer = null;
  }

  async _enqueuePendingFacts(token) {
    if (this.oursprivacyPersistent.getOptedOut(token)) return;
    const pending = await this._mobileSession.pendingQueueFacts();
    for (const record of pending) {
      const fact = normalizeMobilePayload(record.fact);
      const queued = await this._enqueueEvent(
        token,
        fact.event,
        fact.eventProperties,
        null,
        {
          sid: fact.defaultProperties.sid,
          mobile_occurred_at: fact.eventProperties.mobile_occurred_at,
        },
        record.id,
        record.visitorId,
        false,
        {
          appVersion: record.appVersion ?? fact.eventProperties.app_version,
          appBuild: record.appBuild ?? fact.eventProperties.app_build,
        },
        true,
        record.isManuallySetId,
      );
      if (queued === false) {
        if (this.oursprivacyPersistent.getOptedOut(token)) return;
        throw new Error('Mobile fact was not queued');
      }
      await this._mobileSession.markFactQueued(record.id);
      await this._mobileSession.acknowledgeFact(record.id);
    }
  }

  _subscribeToAppState(token) {
    if (
      this._appStateSubscription ||
      !AppState ||
      typeof AppState.addEventListener !== 'function'
    ) {
      return;
    }
    this._appStateSubscription = AppState.addEventListener(
      'change',
      (nextState) => {
        this._latestAppState = nextState;
        this._hasAppStateEvent = true;
        const at = {
          wallMs: this._mobileSession.wallNow(),
          monotonicMs: this._mobileSession.monotonicNow(),
        };
        this._latestAppStateAt = at;
        if (!this._initialized) return Promise.resolve();
        return this._serialize(async () => {
          // Drain receipts queued before disposal so background time stays out of engagement.
          if (!this._initialized && !this._disposed) return;
          if (nextState === 'inactive' && Platform.OS === 'ios') {
            if (!this._appForegrounded) return;
            this._appForegrounded = false;
            this._appInactive = true;
            this._stopCheckpoint();
            if (
              !this.oursprivacyPersistent.getOptedOut(token) &&
              this._isMobilePlatform()
            ) {
              await this._mobileSession.pause(at);
              await this._enqueuePendingFacts(token);
            }
          } else if (nextState === 'background') {
            this._appForegrounded = false;
            this._appInactive = false;
            this._stopCheckpoint();
            if (
              !this.oursprivacyPersistent.getOptedOut(token) &&
              this._isMobilePlatform()
            ) {
              await this._mobileSession.background(at);
              await this._enqueuePendingFacts(token);
            }
            if (this._flushOnBackgroundEnabled) {
              this.flush(token).catch((error) => logFailure(token, error));
            }
          } else if (nextState === 'active') {
            const wasInactive = this._appInactive;
            this._appForegrounded = true;
            this._appInactive = false;
            if (
              !this.oursprivacyPersistent.getOptedOut(token) &&
              this._isMobilePlatform()
            ) {
              const resumed =
                wasInactive && (await this._mobileSession.resume(at));
              if (!resumed) {
                await this._mobileSession.foreground(
                  this._trackAutomaticEvents,
                  true,
                  at,
                );
              }
              await this._enqueuePendingFacts(token);
              this._startCheckpoint(token);
            }
          }
        }).catch((error) => logFailure(token, error));
      },
    );
  }

  // Ingest strips unknown defaults, so mobile metadata belongs in eventProperties.
  getDefaultProperties(token, mobileSnapshot, includeAttribution = true) {
    const { OS, Version, constants } = Platform;
    const { Model, Manufacturer, Brand, Release } = constants || {};
    const { width, height } = Dimensions.get('screen');

    const props = {
      device_type: 'mobile',
      os_name: OS === 'ios' ? 'iOS' : OS === 'android' ? 'Android' : OS,
      // Android's Platform.Version is the API level; Release is the OS version.
      os_version: String(OS === 'android' && Release ? Release : Version),
      version: `react-native@${packageJson.version}`,
      screen_width: width,
      screen_height: height,
    };
    if (OS === 'ios') {
      props.device_vendor = 'Apple';
      if (Model) props.device_model = Model;
    } else if (OS === 'android') {
      props.device_vendor = Manufacturer || Brand || undefined;
      if (Model) props.device_model = Model;
    }

    const attribution = this._attributionDefaultProperties[token];
    if (
      includeAttribution &&
      attribution &&
      Object.keys(attribution).length > 0
    ) {
      Object.assign(props, attribution);
    }

    if (mobileSnapshot && this._isMobilePlatform()) {
      props.sid = mobileSnapshot.sid;
    }

    return props;
  }

  async reset(token) {
    return this._serialize(async () => {
      const resumeForeground =
        this._appForegrounded &&
        this._initialized &&
        !this.oursprivacyPersistent.getOptedOut(token) &&
        this._isMobilePlatform();
      this._stopCheckpoint();
      if (resumeForeground) {
        await this._mobileSession.rotateSession();
        await this._enqueuePendingFacts(token);
      } else {
        await this._mobileSession.resetSession();
        await this._enqueuePendingFacts(token);
      }
      try {
        await this.oursprivacyPersistent.reset(token);
      } catch (error) {
        if (this.oursprivacyPersistent.getIsManuallySetId?.(token)) {
          this.config.setIsManuallySetId(token, true);
        }
        throw error;
      }
      this.config.setIsManuallySetId(token, true);
      this._defaultEventProperties[token] = {};
      this._defaultUserCustomProperties[token] = {};
      this._defaultUserConsentProperties[token] = {};
      this._attributionDefaultProperties[token] = {};
      if (resumeForeground) {
        await this._mobileSession.announceRotatedSession();
        await this._enqueuePendingFacts(token);
        this._startCheckpoint(token);
      }
    });
  }

  async track(token, eventName, properties, userProperties) {
    if (typeof eventName === 'string' && eventName.startsWith('$mobile_')) {
      OursPrivacyLogger.warn(
        token,
        'Event names starting with $mobile_ are reserved',
      );
      return;
    }
    const atMs = Date.now();
    const eventProperties = copyProperties(properties);
    const callerUserProperties = copyProperties(userProperties);
    return this._serialize(() =>
      this._track(
        token,
        eventName,
        eventProperties,
        callerUserProperties,
        true,
        atMs,
      ),
    );
  }

  async trackScreen(token, screenName) {
    const at = {
      wallMs: Date.now(),
      monotonicMs: this._mobileSession.monotonicNow(),
    };
    return this._serialize(async () => {
      if (
        this.oursprivacyPersistent.getOptedOut(token) ||
        !this._isMobilePlatform()
      ) {
        return;
      }
      await this._mobileSession.screen(screenName, at);
      await this._enqueuePendingFacts(token);
    });
  }

  async _track(
    token,
    eventName,
    properties,
    userProperties,
    includeEventDefaults = true,
    atMs = Date.now(),
  ) {
    if (this.oursprivacyPersistent.getOptedOut(token)) {
      OursPrivacyLogger.log(
        token,
        `User has opted out of tracking, skipping tracking.`,
      );
      return;
    }

    // Never the name: apps put URLs and identifiers in event names too.
    OursPrivacyLogger.log(token, 'Tracking an event');

    const snapshot = this._isMobilePlatform()
      ? await this._mobileSession.snapshot(atMs)
      : null;
    if (snapshot) {
      await this._mobileSession.drainPendingFacts();
      await this._enqueuePendingFacts(token);
    }
    await this._enqueueEvent(
      token,
      eventName,
      properties,
      userProperties,
      snapshot,
      undefined,
      undefined,
      includeEventDefaults,
    );
  }

  async _enqueueEvent(
    token,
    eventName,
    properties,
    userProperties,
    snapshot,
    distinctId = uuidv4(),
    visitorId = this.oursprivacyPersistent.getVisitorId(token),
    includeEventDefaults = true,
    appMetadata,
    isCanonicalFact = false,
    isManuallySetId = this.config.getIsManuallySetId?.(token) ?? false,
  ) {
    const rawEventProps = {
      ...(includeEventDefaults
        ? this._defaultEventProperties[token] || {}
        : {}),
      ...properties,
    };
    let eventData = {
      event: eventName,
      visitor_id: visitorId,
      distinct_id: distinctId,
      isManuallySetId,
      eventProperties:
        Object.keys(rawEventProps).length > 0 ? rawEventProps : null,
      userProperties: isCanonicalFact
        ? null
        : this._composeUserProperties(token, userProperties),
      defaultProperties: this.getDefaultProperties(
        token,
        snapshot,
        !isCanonicalFact,
      ),
    };
    if (snapshot && this._isMobilePlatform()) {
      eventData = normalizeMobilePayload(eventData, {
        mobile_occurred_at: snapshot.mobile_occurred_at,
        app_version: appMetadata
          ? appMetadata.appVersion
          : this._mobileSession.appVersion,
        app_build: appMetadata
          ? appMetadata.appBuild
          : this._mobileSession.appBuild,
      });
      if (eventData.eventProperties.mobile_contract_version == null) {
        OursPrivacyLogger.warn(
          token,
          'Mobile analytics metadata omitted to keep event properties within ingest limits.',
        );
      }
    }
    await this._coreReady;
    return this.core.addToOursPrivacyQueue(
      token,
      OursPrivacyType.EVENTS,
      eventData,
    );
  }

  _composeUserProperties(token, perCallUserProps) {
    const wirePerCall = toWireUserProperties(perCallUserProps);

    const defaultCustom = this._defaultUserCustomProperties[token] || {};
    const defaultConsent = this._defaultUserConsentProperties[token] || {};
    const hasDefaultCustom = Object.keys(defaultCustom).length > 0;
    const hasDefaultConsent = Object.keys(defaultConsent).length > 0;
    const hasPerCall = wirePerCall && Object.keys(wirePerCall).length > 0;

    if (!hasDefaultCustom && !hasDefaultConsent && !hasPerCall) {
      return null;
    }

    const merged = { ...(wirePerCall || {}) };

    if (hasDefaultCustom || wirePerCall?.custom_properties) {
      merged.custom_properties = {
        ...defaultCustom,
        ...(wirePerCall?.custom_properties || {}),
      };
    }

    const consent = { ...defaultConsent, ...(wirePerCall?.consent || {}) };
    if (Object.keys(consent).length > 0) {
      merged.consent = consent;
    } else {
      delete merged.consent;
    }

    if (Object.keys(merged).length === 0) return null;

    return merged;
  }

  setLoggingEnabled(token, loggingEnabled) {
    this.config.setLoggingEnabled(token, loggingEnabled);
  }

  setServerURL(token, serverURL) {
    this.config.setServerURL(token, serverURL);
  }

  setFlushBatchSize(token, flushBatchSize) {
    this.config.setFlushBatchSize(token, flushBatchSize);
  }

  setFlushOnBackground(token, flushOnBackground) {
    this._flushOnBackgroundEnabled = !!flushOnBackground;
    OursPrivacyLogger.log(
      token,
      `Set flushOnBackground: ${this._flushOnBackgroundEnabled}`,
    );
  }

  flush(token) {
    return this._serialize(() => ({
      completion: this._initialized ? this.core.flush(token) : undefined,
    })).then(({ completion }) => completion);
  }

  async optOutTracking(token) {
    this._consentRevision += 1;
    this.core.cancelPendingUploads(token);
    const persistOptOut = this._setOptedOutTrackingFlag(token, true);
    return this._serialize(async () => {
      this._stopCheckpoint();
      this._defaultEventProperties[token] = {};
      this._defaultUserCustomProperties[token] = {};
      this._defaultUserConsentProperties[token] = {};
      this._attributionDefaultProperties[token] = {};
      const firstOpenAccepted = OursPrivacyQueueManager.hasAcceptedFirstOpen(
        token,
        OursPrivacyType.EVENTS,
      );
      // A storage failure in one step must not skip the next: events queued
      // before the opt-out are never sent. The first failure is still reported.
      const steps = [
        () => persistOptOut,
        () => this._setOptedOutTrackingFlag(token, true),
        () => this._mobileSession.disableTracking(firstOpenAccepted),
        () => OursPrivacyQueueManager.clearQueue(token, OursPrivacyType.EVENTS),
        () => {
          this.config.setIsManuallySetId(token, true);
          return this.oursprivacyPersistent.rotateVisitorIdForOptOut(token);
        },
        () =>
          this.oursprivacyPersistent.reset(token, { preserveVisitorId: true }),
      ];
      const failures = [];
      for (const step of steps) {
        try {
          await step();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length > 0) throw failures[0];
      OursPrivacyLogger.log(token, 'User has opted out of tracking');
    });
  }

  async optInTracking(token) {
    const revision = ++this._consentRevision;
    return this._serialize(async () => {
      if (revision !== this._consentRevision) return;
      if (this.oursprivacyPersistent.getOptedOut(token)) {
        await this._finishOptOut(token);
        if (revision !== this._consentRevision) return;
      }
      await this._setOptedOutTrackingFlag(token, false);
      this._mobileSession = this._createMobileSession(token);
      this._mobileSession.appVersion = this._appVersion;
      this._mobileSession.appBuild = this._appBuild;
      await this._mobileSession.load();
      if (this._appForegrounded && this._isMobilePlatform()) {
        await this._mobileSession.foreground(this._trackAutomaticEvents);
        await this._enqueuePendingFacts(token);
        this._startCheckpoint(token);
      }
      this.core.startProcessingQueue(token);
      OursPrivacyLogger.log(token, 'User has opted in to tracking');
      await this._track(token, '$opt_in');
    });
  }

  // Repeats whatever a failed opt-out left undone. Tracking stays closed while
  // this throws, so an opt-in never resumes the old visitor or their events.
  async _finishOptOut(token) {
    if (!this._mobileSession.disabled) {
      await this._mobileSession.disableTracking(
        OursPrivacyQueueManager.hasAcceptedFirstOpen(
          token,
          OursPrivacyType.EVENTS,
        ),
      );
    }
    await OursPrivacyQueueManager.clearQueue(token, OursPrivacyType.EVENTS);
    await this.oursprivacyPersistent.prepareVisitorIdForOptIn(token);
  }

  async _setOptedOutTrackingFlag(token, optedOut, explicitDecision = true) {
    const consentRevision = this._consentRevision;
    const previous = this.oursprivacyPersistent.getOptedOut(token);
    const revision = this.oursprivacyPersistent.updateOptedOut(token, optedOut);
    try {
      await this.oursprivacyPersistent.persistOptedOut(token, explicitDecision);
    } catch (error) {
      if (!optedOut) {
        this.oursprivacyPersistent.updateOptedOut(token, previous, revision);
      }
      if (
        explicitDecision &&
        consentRevision === this._consentRevision &&
        this.oursprivacyPersistent.getOptedOut(token)
      ) {
        try {
          await this.oursprivacyPersistent.persistOptedOut(token, true);
        } catch {
          OursPrivacyLogger.error(
            token,
            'Unable to persist closed tracking decision',
          );
        }
      }
      throw error;
    }
  }

  hasOptedOutTracking(token) {
    return this.oursprivacyPersistent.getOptedOut(token);
  }

  // identify(userProperties) — caller supplies identifying fields inside the
  // userProperties bag (most commonly externalId). Merging with store-level
  // default custom/consent properties is identical to track() — see
  // _composeUserProperties for the consent guard.
  async identify(token, userProperties) {
    const atMs = Date.now();
    const callerUserProperties = copyProperties(userProperties);
    return this._serialize(() =>
      this._track(token, '$identify', null, callerUserProperties, false, atMs),
    );
  }

  getVisitorId(token) {
    return this.oursprivacyPersistent.getVisitorId(token);
  }

  async setVisitorId(token, visitorId) {
    return this._serialize(() => this._setVisitorId(token, visitorId));
  }

  async _setVisitorId(token, visitorId) {
    // One gate for setVisitorId(), the visitorId init option and deep links.
    if (
      typeof visitorId === 'string' &&
      visitorId.length > MAX_VISITOR_ID_LENGTH
    ) {
      OursPrivacyLogger.warn(
        token,
        `Ignoring a visitor ID longer than ${MAX_VISITOR_ID_LENGTH} characters.`,
      );
      return;
    }
    const previous = this.oursprivacyPersistent.getVisitorId(token);
    const resumeForeground =
      previous !== visitorId &&
      this._initialized &&
      this._appForegrounded &&
      !this.oursprivacyPersistent.getOptedOut(token) &&
      this._isMobilePlatform();
    if (previous !== visitorId) {
      this._stopCheckpoint();
      if (resumeForeground) {
        await this._mobileSession.rotateSession();
        await this._enqueuePendingFacts(token);
      } else {
        await this._mobileSession.resetSession();
        await this._enqueuePendingFacts(token);
      }
    }
    this.config.setIsManuallySetId(token, true);
    await this.oursprivacyPersistent.setExplicitVisitorId(token, visitorId);
    if (resumeForeground) {
      await this._mobileSession.announceRotatedSession();
      await this._enqueuePendingFacts(token);
      this._startCheckpoint(token);
    }
  }

  async trackDeepLink(token, url) {
    const atMs = Date.now();
    return this._serialize(() => this._trackDeepLink(token, url, atMs));
  }

  async _trackDeepLink(token, url, atMs = Date.now()) {
    if (!url || typeof url !== 'string') {
      OursPrivacyLogger.log(
        token,
        'trackDeepLink called with invalid URL, skipping.',
      );
      return;
    }

    if (this.oursprivacyPersistent.getOptedOut(token)) {
      OursPrivacyLogger.log(token, 'trackDeepLink skipped: user is opted out.');
      return;
    }

    OursPrivacyLogger.log(token, 'trackDeepLink processed');

    const attribution = parseAttributionFromURL(url);

    this._attributionDefaultProperties[token] = {
      ...(attribution.utmParams || {}),
      ...(attribution.clickIds || {}),
    };

    if (attribution.oursVisitorId) {
      await this._setVisitorId(token, attribution.oursVisitorId);
    }

    await this._track(
      token,
      '$deep_link_opened',
      undefined,
      undefined,
      false,
      atMs,
    );
  }

  updateDefaultEventProperties(token, properties) {
    this._defaultEventProperties[token] = {
      ...(this._defaultEventProperties[token] || {}),
      ...properties,
    };
  }

  updateDefaultUserCustomProperties(token, properties) {
    this._defaultUserCustomProperties[token] = {
      ...(this._defaultUserCustomProperties[token] || {}),
      ...properties,
    };
  }

  updateDefaultUserConsentProperties(token, properties) {
    this._defaultUserConsentProperties[token] = {
      ...(this._defaultUserConsentProperties[token] || {}),
      ...properties,
    };
  }

  async _applyInitializationOptions(token, options) {
    if (!options || typeof options !== 'object') {
      return;
    }

    if (options.defaultEventProperties) {
      this.updateDefaultEventProperties(token, options.defaultEventProperties);
    }
    if (options.defaultUserCustomProperties) {
      this.updateDefaultUserCustomProperties(
        token,
        options.defaultUserCustomProperties,
      );
    }
    if (options.defaultUserConsentProperties) {
      this.updateDefaultUserConsentProperties(
        token,
        options.defaultUserConsentProperties,
      );
    }
    if (options.visitorId) {
      await this._setVisitorId(token, options.visitorId);
    }
    if (options.initialURL) {
      await this._trackDeepLink(token, options.initialURL);
    }
  }
}
