import { AxeBuilder } from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import { serve } from './server.ts';

const path = '/pocketback/';

/** A test of the built site. It fails when a page logs an error or asks another origin for anything. */
export const test = base.extend<object, { origin: string }>({
  origin: [
    async ({ browserName: _ }, use) => {
      const server = await serve('dist', path);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('the server has no port');
      }
      await use(`http://127.0.0.1:${address.port}`);
      server.closeAllConnections();
      server.close();
    },
    { scope: 'worker' },
  ],
  baseURL: async ({ origin }, use) => use(`${origin}${path}`),
  page: async ({ page, origin }, use) => {
    const problems: string[] = [];
    page.on('request', (request) => {
      if (!request.url().startsWith(`${origin}/`) && !/^(blob|data):/.test(request.url())) {
        problems.push(`request to ${request.url()}`);
      }
    });
    page.on('console', (message) => {
      // WebKit warns about AES-CBC every time it is used, and the backup format is AES-CBC.
      if (
        (message.type() === 'error' || message.type() === 'warning') &&
        !message.text().startsWith('AES-CBC and AES-CTR')
      ) {
        problems.push(message.text());
      }
    });
    page.on('pageerror', (error) => problems.push(error.message));
    await use(page);
    expect(problems).toEqual([]);
  },
});

/** Checks what is on the page now with axe, in light and in dark. */
export async function expectAccessible(page: Page): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page }).setLegacyMode().analyze();
    const found = violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.html)}`);
    expect(found, colorScheme).toEqual([]);
  }
}

/** Checks that nothing sticks out at the narrowest width that is supported. */
export async function expectFits(page: Page): Promise<void> {
  await page.setViewportSize({ width: 320, height: 640 });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);
}

export { expect };
