import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GoogleWeatherClient, GoogleWeatherApiError } from '../../src/clients/google-weather.js';

function createMockResponse<T>(
  data: T,
  { ok = true, status = 200 }: { ok?: boolean; status?: number } = {}
): Partial<Response> {
  return {
    ok,
    status,
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(typeof data === 'string' ? data : JSON.stringify(data)),
  };
}

describe('GoogleWeatherClient', () => {
  let client: GoogleWeatherClient;
  const mockFetch = vi.fn();

  beforeEach(() => {
    client = new GoogleWeatherClient({ apiKey: 'test-api-key' });
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockFetch.mockReset();
  });

  describe('getCurrentConditions', () => {
    it('hits the correct endpoint with location, key, and METRIC units', async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse({ currentTime: '2026-04-28T14:00:00Z' }));

      await client.getCurrentConditions(42.87, -112.58);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('https://weather.googleapis.com/v1/currentConditions:lookup');
      expect(url).toContain('key=test-api-key');
      expect(url).toContain('location.latitude=42.87');
      expect(url).toContain('location.longitude=-112.58');
      expect(url).toContain('unitsSystem=METRIC');
    });

    it('returns the parsed body on success', async () => {
      const body = {
        currentTime: '2026-04-28T14:00:00Z',
        temperature: { degrees: 13.7, unit: 'CELSIUS' },
      };
      mockFetch.mockResolvedValueOnce(createMockResponse(body));

      const result = await client.getCurrentConditions(0, 0);
      expect(result.currentTime).toBe('2026-04-28T14:00:00Z');
      expect(result.temperature?.degrees).toBe(13.7);
    });
  });

  describe('getHourlyForecast', () => {
    it('hits the hours forecast endpoint with default hours=24 and pageSize=24 in a single page', async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse({ forecastHours: [] }));

      await client.getHourlyForecast(42.87, -112.58);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('/forecast/hours:lookup');
      expect(url).toContain('location.latitude=42.87');
      expect(url).toContain('location.longitude=-112.58');
      expect(url).toContain('unitsSystem=METRIC');
      expect(url).toContain('hours=24');
      expect(url).toContain('pageSize=24');
      expect(url).not.toContain('pageToken');
    });

    it('paginates with pageToken until the requested hours are collected', async () => {
      // 30 hours requested → 2 pages of 24 max
      const page1Hours = Array.from({ length: 24 }, (_, i) => ({
        interval: { startTime: `2026-04-30T${String(i).padStart(2, '0')}:00:00Z` },
      }));
      const page2Hours = Array.from({ length: 6 }, (_, i) => ({
        interval: { startTime: `2026-05-01T${String(i).padStart(2, '0')}:00:00Z` },
      }));
      mockFetch
        .mockResolvedValueOnce(createMockResponse({ forecastHours: page1Hours, nextPageToken: 'tok-2' }))
        .mockResolvedValueOnce(createMockResponse({ forecastHours: page2Hours }));

      const result = await client.getHourlyForecast(0, 0, 30);

      expect(mockFetch).toHaveBeenCalledTimes(2);
      const url1 = mockFetch.mock.calls[0][0] as string;
      const url2 = mockFetch.mock.calls[1][0] as string;
      expect(url1).toContain('hours=30');
      expect(url1).toContain('pageSize=24');
      expect(url1).not.toContain('pageToken');
      expect(url2).toContain('hours=30');
      expect(url2).toContain('pageSize=24');
      expect(url2).toContain('pageToken=tok-2');

      expect(result.forecastHours).toHaveLength(30);
    });

    it('stops when the API runs out of pages even if requested hours > returned', async () => {
      mockFetch.mockResolvedValueOnce(
        createMockResponse({ forecastHours: [{ interval: { startTime: '2026-04-30T00:00:00Z' } }] })
      );

      const result = await client.getHourlyForecast(0, 0, 240);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.forecastHours).toHaveLength(1);
    });

    it('caps the requested hours at the API maximum of 240', async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse({ forecastHours: [] }));

      await client.getHourlyForecast(0, 0, 1000);

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('hours=240');
    });
  });

  describe('getDailyForecast', () => {
    it('hits the days forecast endpoint with METRIC units', async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse({ forecastDays: [] }));

      await client.getDailyForecast(42.87, -112.58);

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('/forecast/days:lookup');
      expect(url).toContain('location.latitude=42.87');
      expect(url).toContain('location.longitude=-112.58');
      expect(url).toContain('unitsSystem=METRIC');
    });

    it('requests all 10 days in one page (API default pageSize is 5)', async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse({ forecastDays: [] }));

      await client.getDailyForecast(42.87, -112.58);

      const url = new URL(mockFetch.mock.calls[0][0] as string);
      expect(url.searchParams.get('days')).toBe('10');
      expect(url.searchParams.get('pageSize')).toBe('10');
    });

    it('returns the parsed body on success', async () => {
      const body = {
        forecastDays: [
          {
            displayDate: { year: 2026, month: 4, day: 28 },
            sunEvents: {
              sunriseTime: '2026-04-28T12:30:00Z',
              sunsetTime: '2026-04-29T02:15:00Z',
            },
          },
        ],
      };
      mockFetch.mockResolvedValueOnce(createMockResponse(body));

      const result = await client.getDailyForecast(0, 0);
      expect(result.forecastDays?.[0].sunEvents?.sunriseTime).toBe('2026-04-28T12:30:00Z');
      expect(result.forecastDays?.[0].sunEvents?.sunsetTime).toBe('2026-04-29T02:15:00Z');
    });
  });

  describe('getWeatherAlerts', () => {
    it('hits the public alerts endpoint without the unitsSystem param', async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse({ weatherAlerts: [] }));

      await client.getWeatherAlerts(42.87, -112.58);

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('/publicAlerts:lookup');
      expect(url).toContain('location.latitude=42.87');
      expect(url).toContain('location.longitude=-112.58');
      // The alerts endpoint rejects unitsSystem as an unknown field.
      expect(url).not.toContain('unitsSystem');
    });
  });

  describe('error handling', () => {
    it('throws a GoogleWeatherApiError with category=authentication for 401', async () => {
      mockFetch.mockResolvedValueOnce(
        createMockResponse({ error: { message: 'Invalid key' } }, { ok: false, status: 401 })
      );

      await expect(client.getCurrentConditions(0, 0)).rejects.toMatchObject({
        name: 'GoogleWeatherApiError',
        category: 'authentication',
        statusCode: 401,
      });
    });

    it('throws a GoogleWeatherApiError with category=rate_limit for 429', async () => {
      // Every try is rate limited (a GET is tried three times).
      mockFetch.mockResolvedValue(
        createMockResponse({}, { ok: false, status: 429 })
      );

      await expect(client.getHourlyForecast(0, 0)).rejects.toMatchObject({
        name: 'GoogleWeatherApiError',
        category: 'rate_limit',
        statusCode: 429,
        isRetryable: true,
      });
    });

    it('throws a GoogleWeatherApiError with category=service_unavailable for 5xx', async () => {
      mockFetch.mockResolvedValue(
        createMockResponse({}, { ok: false, status: 503 })
      );

      await expect(client.getWeatherAlerts(0, 0)).rejects.toMatchObject({
        name: 'GoogleWeatherApiError',
        category: 'service_unavailable',
        statusCode: 503,
        isRetryable: true,
      });
    });

    it('wraps fetch errors as a network GoogleWeatherApiError', async () => {
      mockFetch.mockRejectedValueOnce(new Error('ECONNRESET'));

      const err = await client.getCurrentConditions(0, 0).catch((e) => e);
      expect(err).toBeInstanceOf(GoogleWeatherApiError);
      expect(err.category).toBe('network');
      expect(err.isRetryable).toBe(true);
    });
  });
});
