#!/usr/bin/env node

import { FastMCP } from 'fastmcp';
import { z } from 'zod';

const BASE_URL = 'https://backend.composio.dev/api/v3';

function getApiKey(): string {
  const key = process.env.COMPOSIO_API_KEY;
  if (!key) throw new Error('COMPOSIO_API_KEY environment variable is required');
  return key;
}

function getUserId(): string {
  return process.env.COMPOSIO_USER_ID || 'default';
}

async function api(
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>
): Promise<unknown> {
  const url = `${BASE_URL}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': getApiKey(),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const data = await res.json();
  if (!res.ok) {
    const err = (data as any)?.error;
    throw new Error(
      err?.message || err?.suggested_fix || `API error ${res.status}: ${JSON.stringify(data)}`
    );
  }
  return data;
}

// --- MCP Server ---

const server = new FastMCP({
  name: 'composio-mcp',
  version: '1.0.0',
  instructions: `Composio MCP Server — gives agents access to 850+ app integrations (social media, CRMs, email, etc.) via Composio's managed OAuth and tool execution platform.

Use composio_search_tools to discover available tools, composio_get_tool to see input parameters, and composio_execute to run any tool.

Common social media tool slugs:
- TWITTER_CREATE_A_POST — post a tweet
- LINKEDIN_CREATE_A_LINKEDIN_POST — post on LinkedIn
- REDDIT_SUBMIT_A_POST — post on Reddit
- FACEBOOK_CREATE_PAGE_POST — post to a Facebook page
- INSTAGRAM_PUBLISH_INSTAGRAM_MEDIA — publish on Instagram

Always call composio_search_tools first if you don't know the exact tool slug.`,
});

// Tool 1: Search/discover tools
server.addTool({
  name: 'composio_search_tools',
  description: `Search Composio's catalog of 850+ app integrations to find available tools.

Use this to discover tool slugs before executing them. Filter by toolkit (e.g. "twitter", "linkedin") or search by keyword.

Examples:
- Find all Twitter tools: toolkit_slug = "twitter"
- Find posting tools: query = "create post"
- Find LinkedIn tools: toolkit_slug = "linkedin"`,
  parameters: z.object({
    toolkit_slug: z
      .string()
      .optional()
      .describe('Filter by toolkit (e.g. "twitter", "linkedin", "reddit", "facebook", "instagram", "gmail", "slack")'),
    query: z
      .string()
      .optional()
      .describe('Search query to find tools by name or description'),
    important: z
      .boolean()
      .optional()
      .describe('Only show important/featured tools'),
    limit: z
      .number()
      .optional()
      .default(20)
      .describe('Max results to return (default 20, max 100)'),
  }),
  execute: async (args) => {
    const params = new URLSearchParams();
    params.set('toolkit_versions', 'latest');
    if (args.toolkit_slug) params.set('toolkit_slug', args.toolkit_slug);
    if (args.query) params.set('query', args.query);
    if (args.important) params.set('important', 'true');
    if (args.limit) params.set('limit', String(Math.min(args.limit, 100)));

    const data = (await api('GET', `/tools?${params}`)) as any;
    const items = data.items || [];

    if (items.length === 0) {
      return 'No tools found matching your search. Try a different toolkit_slug or query.';
    }

    const summary = items.map((t: any) => ({
      slug: t.slug,
      name: t.name,
      toolkit: t.toolkit?.name,
      description: t.description || t.human_description,
      no_auth: t.no_auth,
    }));

    return JSON.stringify(
      { total: data.total_items || items.length, tools: summary },
      null,
      2
    );
  },
});

// Tool 2: Get tool details + input schema
server.addTool({
  name: 'composio_get_tool',
  description: `Get detailed information about a specific Composio tool, including its input parameters and schema.

Call this before composio_execute to understand what arguments a tool requires.

Example: slug = "TWITTER_CREATE_A_POST"`,
  parameters: z.object({
    slug: z.string().describe('The tool slug (e.g. "TWITTER_CREATE_A_POST")'),
  }),
  execute: async (args) => {
    const data = (await api(
      'GET',
      `/tools/${encodeURIComponent(args.slug)}?toolkit_versions=latest`
    )) as any;

    return JSON.stringify(
      {
        slug: data.slug,
        name: data.name,
        toolkit: data.toolkit?.name,
        description: data.description || data.human_description,
        version: data.version,
        no_auth: data.no_auth,
        input_parameters: data.input_parameters,
        output_parameters: data.output_parameters,
      },
      null,
      2
    );
  },
});

// Tool 3: Execute any Composio tool
server.addTool({
  name: 'composio_execute',
  description: `Execute any Composio tool by its slug with the provided arguments.

The user must have a connected account for the toolkit (e.g. connected their Twitter account via Composio dashboard).

Steps:
1. Use composio_search_tools to find the tool slug
2. Use composio_get_tool to see required input parameters
3. Use this tool to execute it

Example — post a tweet:
  slug: "TWITTER_CREATE_A_POST"
  arguments: { "text": "Hello from my AI agent!" }`,
  parameters: z.object({
    slug: z.string().describe('The tool slug to execute (e.g. "TWITTER_CREATE_A_POST")'),
    arguments: z
      .record(z.string(), z.any())
      .optional()
      .describe('Key-value arguments required by the tool'),
    text: z
      .string()
      .optional()
      .describe('Natural language description of what to do (alternative to structured arguments)'),
    connected_account_id: z
      .string()
      .optional()
      .describe('Specific connected account ID (optional — auto-resolved if only one connection exists)'),
  }),
  execute: async (args) => {
    const body: Record<string, unknown> = {
      user_id: getUserId(),
    };

    if (args.arguments) body.arguments = args.arguments;
    if (args.text) body.text = args.text;
    if (args.connected_account_id)
      body.connected_account_id = args.connected_account_id;

    const data = await api(
      'POST',
      `/tools/execute/${encodeURIComponent(args.slug)}`,
      body
    );

    return JSON.stringify(data, null, 2);
  },
});

// Tool 4: List connected accounts
server.addTool({
  name: 'composio_list_connections',
  description: `List all connected accounts (OAuth connections) configured in Composio.

Shows which services the user has authenticated with and their connection IDs. Use this to check if a platform is connected before trying to execute a tool.`,
  parameters: z.object({
    toolkit_slug: z
      .string()
      .optional()
      .describe('Filter by toolkit (e.g. "twitter", "linkedin")'),
  }),
  execute: async (args) => {
    const params = new URLSearchParams();
    if (args.toolkit_slug) params.set('toolkit_slug', args.toolkit_slug);

    const data = (await api(
      'GET',
      `/connectedAccounts?${params}`
    )) as any;

    const items = data.items || data.connectedAccounts || [];

    if (items.length === 0) {
      return 'No connected accounts found. Connect accounts at https://platform.composio.dev';
    }

    const summary = items.map((c: any) => ({
      id: c.id,
      toolkit: c.toolkitSlug || c.appName,
      status: c.status,
      created: c.createdAt,
    }));

    return JSON.stringify(summary, null, 2);
  },
});

// Tool 5: Get tool input from natural language
server.addTool({
  name: 'composio_generate_input',
  description: `Generate structured tool input from a natural language description. Useful when you know WHAT you want to do but not the exact parameter format.

Example:
  slug: "TWITTER_CREATE_A_POST"
  text: "Post a tweet saying Hello World with the hashtag #AI"`,
  parameters: z.object({
    slug: z.string().describe('The tool slug'),
    text: z.string().describe('Natural language description of what you want the tool to do'),
  }),
  execute: async (args) => {
    const data = await api(
      'POST',
      `/tools/execute/${encodeURIComponent(args.slug)}/input`,
      {
        text: args.text,
        user_id: getUserId(),
      }
    );

    return JSON.stringify(data, null, 2);
  },
});

// Start
server.start({ transportType: 'stdio' });
