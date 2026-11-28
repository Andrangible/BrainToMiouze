import type { Page } from '@playwright/test'

/** « ⋯ » then « Partition de test »: the test score replaces the current one. */
export async function openTestScore(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Plus d’actions' }).click()
  await page.getByRole('menuitem', { name: 'Partition de test' }).click()
}
