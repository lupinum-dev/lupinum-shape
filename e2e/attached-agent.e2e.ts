import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { AgentEvalDriver } from "../packages/shape-mcp/eval/evalDriver";
import { collectRuntimeFailures } from "./helpers";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(rootDirectory, "packages/shape-mcp/dist/server.mjs");

test.use({ trace: "off" });

test("the real MCP agent pairs with Studio, draws, and one undo takes its step back", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const runtimeFailures = collectRuntimeFailures(page);
  await page.goto("/");
  const attached = await startAttachedAgent(new URL(page.url()).origin);

  try {
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByTestId("agent-status").click();
    await page.getByTestId("agent-pairing-file").setInputFiles(attached.descriptorPath);
    await expect(page.getByTestId("agent-status")).toHaveAttribute("data-status", "connected");
    // The one-time pairing file is gone once it was used.
    await expect
      .poll(() =>
        access(attached.descriptorPath).then(
          () => true,
          () => false,
        ),
      )
      .toBe(false);
    expect((await attached.driver.inspect()).counts.entities).toBe(0);

    const drawn = page.getByLabel("Drawing canvas", { exact: true }).locator(".geo");
    await attached.driver.commit(circleCommand);
    await expect(drawn).toHaveCount(1);
    await expect(page.getByRole("list", { name: "Agent activity" })).toContainText(/circle/i);

    // A preview made before the designer changed the file must not land.
    const stale = await attached.driver.preview(lineCommand);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Undo / }).click();
    await expect(drawn).toHaveCount(0);
    const refused = await attached.driver.callEnvelope("commit_preview", {
      expectedGeneration: stale.baseGeneration,
      expectedRevision: stale.baseRevision,
      previewToken: stale.previewToken,
    });
    expect(refused.envelope.ok).toBe(false);
    if (!refused.envelope.ok) expect(refused.envelope.error._tag).toBe("AgentStaleGenerationError");
    expect((await attached.driver.inspect()).counts.entities).toBe(0);

    await page.getByTestId("agent-status").click();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(page.getByTestId("agent-status")).toHaveAttribute("data-status", "idle");
    expect(runtimeFailures).toEqual([]);
  } finally {
    await attached.client.close();
  }
});

const circleCommand = {
  payload: {
    center: newPoint(0, 0),
    construction: false,
    radius: 14,
  },
  type: "createCircle",
};

const lineCommand = {
  payload: {
    construction: false,
    end: newPoint(10, 10),
    start: newPoint(0, 0),
  },
  type: "createLine",
};

function newPoint(x: number, y: number) {
  return { kind: "new", point: { x, y } } as const;
}

async function startAttachedAgent(studioOrigin: string) {
  let stderr = "";
  let resolveDescriptorPath!: (descriptorPath: string) => void;
  let rejectDescriptorPath!: (cause: Error) => void;
  const descriptorPath = new Promise<string>((resolve, reject) => {
    resolveDescriptorPath = resolve;
    rejectDescriptorPath = reject;
  });
  const transport = new StdioClientTransport({
    args: [serverPath, "--mode", "studio", "--allow-origin", studioOrigin, "--no-copy-pairing"],
    command: process.execPath,
    cwd: rootDirectory,
    env: getDefaultEnvironment(),
    stderr: "pipe",
  });
  const timeout = setTimeout(
    () =>
      rejectDescriptorPath(new Error(`Timed out waiting for attached descriptor path.\n${stderr}`)),
    10_000,
  );
  transport.stderr?.on("data", (chunk: Buffer | string) => {
    stderr += chunk.toString();
    const match = stderr.match(/Fallback pairing file: (.+)(?:\r?\n|$)/);
    if (match?.[1]) resolveDescriptorPath(match[1].trim());
  });
  const client = new Client({
    name: "lupinum-attached-agent-e2e",
    version: "0.1.0",
  });

  try {
    await client.connect(transport);
    const privateDescriptorPath = await descriptorPath;
    clearTimeout(timeout);
    return {
      client,
      descriptorPath: privateDescriptorPath,
      driver: new AgentEvalDriver(client),
    };
  } catch (cause) {
    clearTimeout(timeout);
    await client.close().catch(() => undefined);
    throw cause;
  }
}
