export function uuidv4() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// What failed, safe to log: an error's message can quote event data, URLs or
// storage keys, which contain the token.
export function describeError(error) {
  if (error?.name === 'OursPrivacyHttpError' && error.code) {
    return `HTTP ${error.code}`;
  }
  return error?.name || typeof error;
}

const isPlainContainer = (value) => {
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const copyValue = (value) => {
  if (value === null || typeof value !== 'object') return value;
  if (typeof value.toJSON === 'function' || !isPlainContainer(value)) {
    // Freeze Dates and other custom objects to the JSON that would be sent.
    const json = JSON.stringify(value);
    return json === undefined ? undefined : JSON.parse(json);
  }
  const copy = Array.isArray(value) ? [] : {};
  for (const key of Object.keys(value)) {
    copy[key] = copyValue(value[key]);
  }
  return copy;
};

// Snapshot caller-supplied properties at call time so later mutations of the
// caller's objects (top-level or nested) cannot change a queued event. Keys
// with undefined values are kept so payload composition is unchanged; values
// that cannot be copied are returned as-is for the existing payload check.
export function copyProperties(value) {
  try {
    return copyValue(value);
  } catch {
    return value;
  }
}
