import * as crypto from 'crypto';
import { test, expect, APIRequestContext } from '@playwright/test';
import 'dotenv/config';

const CONFIG = {
  CLIENT_ID: process.env.AFFILIATE_CLIENT_ID || '',
  CLIENT_SECRET: process.env.AFFILIATE_CLIENT_SECRET || '',
  QA_TOKEN: process.env.QA_TRACKER_BEARER_TOKEN || '',
  BASE_URL: process.env.TEST_BASE_URL || 'https://lkeqrid-ws.onrrllir.com',
  AUTH_PATH: '/aquisition/julyapp/authenticate'
};

const RESOURCE_DOMAINS = [
  'wscps.henkeichu.com',
  'wscps.henkeichu.info',
  'wscps.henkeichu.net'
];

function assertEnv() {
  expect(CONFIG.CLIENT_ID, 'AFFILIATE_CLIENT_ID is required').toBeTruthy();
  expect(CONFIG.CLIENT_SECRET, 'AFFILIATE_CLIENT_SECRET is required').toBeTruthy();
  expect(CONFIG.QA_TOKEN, 'QA_TRACKER_BEARER_TOKEN is required').toBeTruthy();
}

function generateHmacSignature(
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  rawBody: string
): string {
  const messagePrefix = `${timestamp}\n${nonce}\n${method.toUpperCase()}\n${path}\n`;

  const message = Buffer.concat([
    Buffer.from(messagePrefix, 'utf8'),
    Buffer.from(rawBody, 'utf8')
  ]);

  return crypto
    .createHmac('sha256', CONFIG.CLIENT_SECRET)
    .update(message)
    .digest('hex');
}

async function getResource(request: APIRequestContext, type: string) {
  const promises = RESOURCE_DOMAINS.map(async (domain) => {
    const url = `https://${domain}/resources?labels=cn&type=${encodeURIComponent(type)}`;

    const res = await request.get(url, {
      headers: {
        Authorization: `Bearer ${CONFIG.QA_TOKEN}`
      },
      timeout: 10_000
    });

    if (!res.ok()) {
      const body = await res.text().catch(() => '');
      throw new Error(`[${domain}] ${type} failed: HTTP ${res.status()} ${body}`);
    }

    return {
      domain,
      url,
      data: await res.json()
    };
  });

  return Promise.any(promises);
}

function getFirstResource(result: { domain: string; data: any }, type: string) {
  const list = Array.isArray(result.data) ? result.data : result.data?.data;

  expect(Array.isArray(list), `${type} response should be an array`).toBeTruthy();
  expect(list.length, `${type} response should not be empty`).toBeGreaterThan(0);

  return list[0];
}

test.describe('Affiliate 全鏈路追蹤自動化驗證', () => {
  test('Steps 1-5: 取得 OTP、組裝 WebView URL、觸發 Domain Tracker', async ({ page, request }) => {
    assertEnv();

    page.on('console', msg => {
      console.log(`[browser console] ${msg.type()}: ${msg.text()}`);
    });

    page.on('requestfailed', req => {
      console.log(`[request failed] ${req.method()} ${req.url()} ${req.failure()?.errorText}`);
    });

    let otp = '';

    await test.step('Step 1: 取得 OTP', async () => {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const nonce = crypto.randomBytes(8).toString('hex');

      const authBody = {
        unique_id: `qa_user_${Date.now()}`,
        display_name: 'QATester'
      };

      const rawBody = JSON.stringify(authBody);

      const signature = generateHmacSignature(
        'POST',
        CONFIG.AUTH_PATH,
        timestamp,
        nonce,
        rawBody
      );

      const authResponse = await request.post(`${CONFIG.BASE_URL}${CONFIG.AUTH_PATH}`, {
        headers: {
          'X-Client-ID': CONFIG.CLIENT_ID,
          'X-Timestamp': timestamp,
          'X-Nonce': nonce,
          'X-Signature': signature,
          'Content-Type': 'application/json'
        },
        data: rawBody,
        timeout: 15_000
      });

      const authText = await authResponse.text();

      expect(
        authResponse.status(),
        `auth failed: ${authText}`
      ).toBe(200);

      const authJson = JSON.parse(authText);

      expect(authJson.redirect_url, 'redirect_url should exist').toBeTruthy();

      const authUrlObj = new URL(authJson.redirect_url);
      otp = authUrlObj.searchParams.get('otp') || '';

      expect(otp, 'otp should exist in redirect_url').toBeTruthy();

      console.log(`[Step 1] OTP: ${otp.substring(0, 15)}...`);
    });

    let finalUrl: URL;

    await test.step('Steps 2-5: Race 取得資源並組裝 WebView URL', async () => {
      const [frontendResult, cdnEncResult, apiResult] = await Promise.all([
        getResource(request, 'frontend'),
        getResource(request, 'cdn_enc'),
        getResource(request, 'api')
      ]);

      console.log(`[Race] frontend winner: ${frontendResult.domain}`);
      console.log(`[Race] cdn_enc winner: ${cdnEncResult.domain}`);
      console.log(`[Race] api winner: ${apiResult.domain}`);

      const frontendResource = getFirstResource(frontendResult, 'frontend');
      const cdnEncResource = getFirstResource(cdnEncResult, 'cdn_enc');
      const apiResource = getFirstResource(apiResult, 'api');

      expect(frontendResource.url, 'frontend url should exist').toBeTruthy();
      expect(apiResource.url, 'api url should exist').toBeTruthy();

      const frontendUrl = frontendResource.url;
      const apiUrl = apiResource.url;

      const configA = frontendResource.metadata?.remote_config_overrides || {};
      const configB = cdnEncResource.metadata?.remote_config_overrides || {};

      const mergedConfig = {
        ...configA,
        ...configB,
        API_URL_PREFIX: apiUrl
      };

      finalUrl = new URL(frontendUrl);
      finalUrl.searchParams.set('mdm', '1');
      finalUrl.searchParams.set('otp', otp);

      for (const [key, value] of Object.entries(mergedConfig)) {
        if (value !== undefined && value !== null) {
          finalUrl.searchParams.append('config', `${key}:::${String(value)}`);
        }
      }

      console.log(`[Step 5] final URL length: ${finalUrl.toString().length}`);
      console.log(`[Step 5] final URL: ${finalUrl.toString()}`);
    });

    await test.step('驗證 domain-tracker request', async () => {
      page.on('request', req => {
  console.log('[request]', req.method(), req.url());
});

page.on('response', res => {
  const url = res.url();

  if (
    url.includes('tracker') ||
    url.includes('track') ||
    url.includes('collect') ||
    url.includes('log') ||
    url.includes('domain')
  ) {
    console.log('[possible tracker response]', res.status(), url);
  }
});

page.on('requestfailed', req => {
  console.log(
    '[request failed]',
    req.method(),
    req.url(),
    req.failure()?.errorText
  );
});

await page.goto(finalUrl.toString(), {
  waitUntil: 'domcontentloaded',
  timeout: 30_000
});

await page.waitForTimeout(15_000);

    //   await page.goto(finalUrl.toString(), {
    //     waitUntil: 'domcontentloaded',
    //     timeout: 30_000
    //   });

      const trackerRequest = await trackerRequestPromise;

      const postData = trackerRequest.postData() || '{}';
      const trackerPayload = JSON.parse(postData);

      console.log('[Tracker] payload:', trackerPayload);

      expect(trackerPayload.domain, 'trackerPayload.domain should exist').toBeTruthy();

      const trackerResponse = await trackerRequest.response();

      expect(trackerResponse, 'tracker response should exist').toBeTruthy();
      expect(trackerResponse?.status()).toBe(200);

      const trackerResult = await trackerResponse?.json();

      expect(trackerResult?.code).toBe(0);
    });
  });
});