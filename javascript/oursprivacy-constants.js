export const OursPrivacyType = {
  EVENTS: '/ingest',
};

export const getQueueKey = (token, type) =>
  `OURSPRIVACY_${token}_${type}_QUEUE`;

// Storage key string kept as-is for backwards compatibility with existing installs.
export const getVisitorIdKey = (token) => `OURSPRIVACY_${token}_DEVICE_ID`;
export const getIsManuallySetIdKey = (token) =>
  `OURSPRIVACY_${token}_IS_MANUALLY_SET_ID`;

export const getOptOutDecisionKey = (token) =>
  `OURSPRIVACY_${token}_OPT_OUT_DECISION_V1`;
export const getOptOutDefaultKey = (token) =>
  `OURSPRIVACY_${token}_OPT_OUT_DEFAULT_V1`;
// 'true' once the visitor ID an opt-out promises to replace has been replaced.
export const getOptOutRotatedKey = (token) =>
  `OURSPRIVACY_${token}_OPT_OUT_ROTATED_V1`;
export const getMobileInstallKey = (token) =>
  `OURSPRIVACY_${token}_MOBILE_INSTALL_V1`;
export const getQueueMetadataKey = (token, type) =>
  `${getQueueKey(token, type)}_METADATA_V1`;

export const getOptedOutKey = (token) => `OURSPRIVACY_${token}_OPT_OUT`;
export const getSuperPropertiesKey = (token) =>
  `OURSPRIVACY_${token}_SUPER_PROPERTIES`;
export const getTimeEventsKey = (token) => `OURSPRIVACY_${token}_TIME_EVENTS`;
export const getAppHasOpenedBeforeKey = (token) =>
  `OURSPRIVACY_${token}_APP_HAS_OPENED_BEFORE`;

export const defaultServerURL = `https://cdn.oursprivacy.com`;
export const defaultBatchSize = 50;
export const minBatchSize = 1;
export const maxBatchSize = 50;
export const defaultFlushInterval = 10 * 1000; // 10s
