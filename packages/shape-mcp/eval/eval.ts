import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import { NodeRuntime } from "@effect/platform-node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { serializeShapeDocument } from "@lupinum/shape/model";
import { ShapeDocumentSchema, strictDecodeOptions } from "@lupinum/shape/schema";
import { applyCoreTransaction } from "@lupinum/shape/transactions";
import { AgentEvalDriver, textResource } from "./evalDriver";
import { agentEvalScenarios } from "./evalScenarios";
import { runLogoEval } from "./logoEval";
import { expectedToolNames, runMcpContractEval } from "./mcpContractEval";

class AgentEvalError extends Schema.TaggedError<AgentEvalError>()("AgentEvalError", {
  cause: Schema.Defect({ includeStack: true }),
  message: Schema.String,
}) {}

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const serverPath = path.join(rootDirectory, "packages/shape-mcp/dist/server.mjs");
const artifactsRoot = path.join(rootDirectory, ".artifacts/agent");

const runAgentEval = Effect.fn("Agent.runEval")(function* () {
  yield* Effect.tryPromise({
    try: () => runAllScenarios(),
    catch: (cause) =>
      AgentEvalError.make({
        cause,
        message: cause instanceof Error ? cause.message : "Agent evaluation failed",
      }),
  });
});

async function runAllScenarios() {
  await mkdir(artifactsRoot, { recursive: true });
  const summaries: unknown[] = [];
  const contract = await runMcpContractEval({
    artifactsRoot,
    rootDirectory,
    serverPath,
  });

  await runLogoEval({ folder: path.join(artifactsRoot, "logo"), serverPath });

  for (const scenario of agentEvalScenarios) {
    summaries.push(await runScenario(scenario));
  }

  await writeJson(path.join(artifactsRoot, "summary.json"), {
    contract,
    generatedAt: new Date().toISOString(),
    scenarios: summaries,
  });
  process.stdout.write(
    `Passed: the drawing contract, the logo tools and ${agentEvalScenarios.length} drawing scenarios\n`,
  );
}

async function runScenario(scenario: (typeof agentEvalScenarios)[number]) {
  const artifactDirectory = path.join(artifactsRoot, scenario.name);
  await mkdir(artifactDirectory, { recursive: true });
  const stderr: string[] = [];
  const transport = new StdioClientTransport({
    args: [serverPath, "--mode", "drawing", "--file-root", artifactDirectory],
    command: process.execPath,
    cwd: rootDirectory,
    env: getDefaultEnvironment(),
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk: Buffer | string) => {
    stderr.push(chunk.toString());
  });
  const client = new Client({
    name: `lupinum-agent-eval-${scenario.name}`,
    version: "0.1.0",
  });
  const driver = new AgentEvalDriver(client);

  try {
    await client.connect(transport);
    const listedTools = await client.listTools();
    const toolNames = listedTools.tools.map((tool) => tool.name).sort();
    assert.deepEqual(toolNames, expectedToolNames);

    const initialJson = textResource(await driver.readResource("shape://document"));
    await scenario.run(driver);
    const finalOverview = await driver.inspect();
    const finalJson = textResource(await driver.readResource("shape://document"));
    const repeatedJson = textResource(await driver.readResource("shape://document"));
    assert.equal(repeatedJson, finalJson, "document resource must be deterministic");

    const exported = await driver.exportSvg();
    const repeatedExport = await driver.exportSvg();
    assert.equal(repeatedExport.svg, exported.svg, "SVG export must be deterministic");

    const rendered = await driver.render();
    const replayedJson = replayTransactions(initialJson, driver.transactions);
    assert.equal(replayedJson, finalJson, "transaction replay must reproduce the final document");

    await writeFile(path.join(artifactDirectory, "initial.lshape.json"), initialJson, "utf8");
    await writeFile(path.join(artifactDirectory, "final.lshape.json"), finalJson, "utf8");
    await writeFile(path.join(artifactDirectory, "final.svg"), exported.svg, "utf8");
    await writeFile(
      path.join(artifactDirectory, "final.png"),
      Buffer.from(rendered.pngBase64, "base64"),
    );
    await writeJson(path.join(artifactDirectory, "transcript.json"), {
      entries: driver.transcript,
      scenario: scenario.name,
      stderr,
    });
    const summary = {
      counts: finalOverview.counts,
      name: scenario.name,
      pngBytes: Buffer.byteLength(rendered.pngBase64, "base64"),
      revision: finalOverview.revision,
      solver: finalOverview.solver,
      svgBytes: Buffer.byteLength(exported.svg, "utf8"),
      transactionCount: driver.transactions.length,
    };
    await writeJson(path.join(artifactDirectory, "summary.json"), summary);
    process.stdout.write(`  ✓ ${scenario.name}\n`);
    return summary;
  } finally {
    await client.close();
  }
}

function replayTransactions(initialJson: string, transactions: AgentEvalDriver["transactions"]) {
  const parsed: unknown = JSON.parse(initialJson);
  let document = Schema.decodeUnknownSync(ShapeDocumentSchema)(parsed, strictDecodeOptions);
  for (const transaction of transactions) {
    document = applyCoreTransaction(document, transaction, "redo");
  }
  return serializeShapeDocument(document);
}

async function writeJson(filePath: string, value: unknown) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

NodeRuntime.runMain(runAgentEval());
