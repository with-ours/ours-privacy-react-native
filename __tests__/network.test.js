import { OursPrivacyNetwork } from '@oursprivacy/react-native/javascript/oursprivacy-network';
import fetchMock from 'jest-fetch-mock';

fetchMock.enableMocks();

beforeEach(() => {
  fetchMock.resetMocks();
  jest.clearAllMocks();
});

afterEach(() => {
  jest.useRealTimers();
  fetchMock.resetMocks();
});

describe('OursPrivacyNetwork', () => {
  const mockToken = 'test-token';
  const mockEndpoint = '/ingest';
  const mockServerURL = 'https://cdn.oursprivacy.com';
  const mockData = [
    {
      event: 'Purchase',
      visitor_id: 'uuid-123',
      distinct_id: 'per-event-uuid',
      eventProperties: { price: 99 },
      userProperties: null,
      defaultProperties: {
        device_type: 'mobile',
        os_name: 'iOS',
        version: '1.1.0',
      },
    },
  ];

  it('sends a successful request', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ success: true, visitor_id: 'abc' }),
      { status: 200 },
    );

    await OursPrivacyNetwork.sendRequest({
      token: mockToken,
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `${mockServerURL}${mockEndpoint}`,
      expect.anything(),
    );
  });

  it('returns the indexed HTTP 200 response for queue acknowledgement', async () => {
    const indexed = {
      success: true,
      visitor_id: 'abc',
      accepted: 0,
      rejected: [{ index: 0, code: 'invalid_session' }],
    };
    fetchMock.mockResponseOnce(JSON.stringify(indexed), { status: 200 });

    const response = await OursPrivacyNetwork.sendRequest({
      token: mockToken,
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
    });

    expect(response).toEqual(indexed);
  });

  it('sends JSON body with token, is_manually_set_id, and data', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }), {
      status: 200,
    });

    await OursPrivacyNetwork.sendRequest({
      token: mockToken,
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
      isManuallySetId: false,
    });

    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(options.body);
    expect(body.token).toBe(mockToken);
    expect(body.is_manually_set_id).toBe(false);
    expect(body.data).toEqual(mockData);
  });

  it('sets is_manually_set_id: true when provided', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }), {
      status: 200,
    });

    await OursPrivacyNetwork.sendRequest({
      token: mockToken,
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
      isManuallySetId: true,
    });

    const [, options] = fetchMock.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body.is_manually_set_id).toBe(true);
  });

  it('does not include ?ip= query param in the URL', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ success: true }), {
      status: 200,
    });

    await OursPrivacyNetwork.sendRequest({
      token: mockToken,
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
    });

    const [url] = fetchMock.mock.calls[0];
    expect(url).not.toContain('?ip=');
    expect(url).toBe(`${mockServerURL}${mockEndpoint}`);
  });

  it('retries on failure and succeeds', async () => {
    jest.useFakeTimers();
    fetchMock.mockResponses(
      [JSON.stringify({}), { status: 500 }],
      [JSON.stringify({ success: true }), { status: 200 }],
    );

    const pending = OursPrivacyNetwork.sendRequest({
      token: mockToken,
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
    });
    await jest.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ success: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('times out a hung request after 30 seconds and retries it (PC-17)', async () => {
    jest.useFakeTimers();
    const signals = [];
    fetchMock
      .mockImplementationOnce(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            signals.push(init.signal);
            init.signal.addEventListener('abort', () => {
              const error = new Error('The operation was aborted.');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      )
      .mockResponseOnce(JSON.stringify({ success: true }), { status: 200 });

    const pending = OursPrivacyNetwork.sendRequest({
      token: mockToken,
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
    });
    await jest.advanceTimersByTimeAsync(29999);
    expect(signals[0].aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(signals[0].aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(2000);
    await expect(pending).resolves.toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('still cancels a timed request on opt-out instead of retrying it', async () => {
    fetchMock.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const error = new Error('The operation was aborted.');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );
    const pending = OursPrivacyNetwork.sendRequest({
      token: 'cancel-token',
      endpoint: mockEndpoint,
      data: mockData,
      serverURL: mockServerURL,
    });
    await Promise.resolve();
    OursPrivacyNetwork.cancelRequests('cancel-token');
    await expect(pending).rejects.toThrow('Request cancelled');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails with an HTTP error and does not retry for client errors', async () => {
    fetchMock.mockResponseOnce('<html>bad request</html>', { status: 400 });

    await expect(
      OursPrivacyNetwork.sendRequest({
        token: mockToken,
        endpoint: mockEndpoint,
        data: mockData,
        serverURL: mockServerURL,
      }),
    ).rejects.toMatchObject({ code: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
