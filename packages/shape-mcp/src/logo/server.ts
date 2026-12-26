import { readFile } from "node:fs/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { version } from "../../package.json" with { type: "json" };
import { logoTools, callLogoTool } from "./tools";
import { createWorkspace } from "./workspace";

const logoPrompt = {
  name: "logo",
  title: "Design a logo",
  description:
    "The way from a briefing to a finished logo: sketch, choose, refine, present, deliver",
  arguments: [
    {
      name: "brief",
      description: "Who the logo is for, what they do, and what must not happen",
      required: false,
    },
  ],
};

/** The skill beside `dist` is the one text about the design process; the prompt hands it out. */
async function logoGuide() {
  const skill = await readFile(new URL("../skills/logo/SKILL.md", import.meta.url), "utf8");
  return skill.replace(/^---\n[\s\S]*?\n---\n+/, "");
}

/** The logo mode: a few tools over one folder of logo descriptions. */
export async function startLogoServer(root: string) {
  const workspace = createWorkspace(root);
  const server = new Server(
    { name: "lupinum-shape", version },
    {
      capabilities: { prompts: {}, tools: {} },
      instructions: `Design logos from exact circles, lines and letters. For a new logo load the \`logo\` skill or the \`logo\` prompt first, if you can. In short: understand the brief, send 16 to 24 rough ideas in one \`sketch\` call, show the sheet and let the person choose by number, rebuild the chosen ones with \`draw\`, compare them with \`sheet\`, then \`present\`, \`mockups\` and \`export\`. Repeated and turned parts need no script: use repeat, copy and mirror in the description. Look at every picture you get back and say what is weak before you go on. Everything is saved in ${root}.`,
    },
  );
  server.setRequestHandler(ListPromptsRequestSchema, () =>
    Promise.resolve({ prompts: [logoPrompt] }),
  );
  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    if (request.params.name !== logoPrompt.name)
      throw new McpError(ErrorCode.InvalidParams, `No prompt "${request.params.name}"`);
    const brief = request.params.arguments?.brief?.trim();
    const guide = await logoGuide();
    return {
      description: logoPrompt.description,
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: brief ? `${guide}\n\n## The brief\n\n${brief}` : guide,
          },
        },
      ],
    };
  });
  server.setRequestHandler(ListToolsRequestSchema, () =>
    Promise.resolve({ tools: [...logoTools] }),
  );
  server.setRequestHandler(CallToolRequestSchema, (request) =>
    callLogoTool(workspace, request.params.name, request.params.arguments ?? {}),
  );
  await server.connect(new StdioServerTransport());
  return server;
}
