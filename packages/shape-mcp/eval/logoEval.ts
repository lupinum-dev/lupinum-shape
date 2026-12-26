import assert from "node:assert/strict";
import { access, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";

/** The way a new user starts the built server: no options, in the folder they work in. */
export async function runLogoEval(input: { readonly folder: string; readonly serverPath: string }) {
  await rm(input.folder, { recursive: true, force: true });
  await mkdir(input.folder, { recursive: true });
  const client = new Client({ name: "logo-eval", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      args: [input.serverPath],
      command: process.execPath,
      cwd: input.folder,
      env: getDefaultEnvironment(),
    }),
  );
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      "compare",
      "draw",
      "export",
      "measure",
      "mockups",
      "present",
      "read",
      "sheet",
      "sketch",
    ]);
    const { messages } = await client.getPrompt({
      name: "logo",
      arguments: { brief: "A bakery called Korn" },
    });
    const [message] = messages;
    assert.ok(message?.content.type === "text");
    assert.match(message.content.text, /^# Logo/);
    assert.match(message.content.text, /A bakery called Korn$/);

    const drawn = await client.callTool({
      name: "draw",
      arguments: {
        name: "korn",
        logo: {
          title: "Korn",
          shapes: { dot: { circle: [0, 0], r: 10 } },
          mark: [{ area: "dot" }],
        },
      },
    });
    assert.ok(!drawn.isError, JSON.stringify(drawn.content));
    await access(path.join(input.folder, "logos/korn.logo.json"));
    const exported = await client.callTool({ name: "export", arguments: { name: "korn" } });
    assert.ok(!exported.isError, JSON.stringify(exported.content));
    await access(path.join(input.folder, "logos/korn/kit"));
  } finally {
    await client.close();
  }
}
