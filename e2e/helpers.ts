import type { Page } from "@playwright/test";

/** Collects console and page errors; a flow expects the list to stay empty. */
export function collectRuntimeFailures(page: Page) {
  const failures: string[] = [];

  page.on("console", (message) => {
    if (message.type() === "error") {
      failures.push(message.text());
    }
  });
  page.on("pageerror", (error) => failures.push(error.message));

  return failures;
}
